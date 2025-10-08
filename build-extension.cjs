#!/usr/bin/env node

/**
 * Build pipeline for Chrome extensions using esbuild + javascript-obfuscator.
 *
 * Expected structure:
 *   project-root/
 *     src/
 *       manifest.json
 *       background.js
 *       content/
 *         script.js
 *       ...
 *
 * Usage:
 *   node build-extension.cjs
 *
 * The script bundles every JavaScript file referenced in manifest.json via
 * esbuild, obfuscates the emitted code, and copies the rest of the static
 * assets to dist/.
 */

const path = require('node:path');
const fs = require('node:fs/promises');
const { build } = require('esbuild');
const JavaScriptObfuscator = require('javascript-obfuscator');

const rootDir = process.cwd();
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');

const obfuscatorOptions = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.2,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.1,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  rotateStringArray: true,
  selfDefending: true,
  stringArray: true,
  stringArrayIndexesType: ['hexadecimal-number'],
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersType: 'function',
  stringArrayThreshold: 0.75,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
};

const manifestFile = path.join(srcDir, 'manifest.json');
const EXCLUDED_DIRECTORIES = new Set(['node_modules', 'dist']);

async function main() {
  await ensureManifest();
  await cleanOutput();

  const manifest = await readManifest();
  const entrySet = new Set(extractManifestScriptEntries(manifest));
  const htmlEntries = await extractHtmlScriptEntries();
  htmlEntries.forEach((item) => entrySet.add(item));
  const scriptEntries = Array.from(entrySet);
  const entryPoints = scriptEntries.map((relativePath) =>
    path.join(srcDir, relativePath)
  );

  if (entryPoints.length === 0) {
    console.warn('No JavaScript entries detected in manifest.json');
  }

  const buildResult =
    entryPoints.length > 0
      ? await runEsbuild(entryPoints)
      : { outputFiles: [] };

  await writeBundledFiles(buildResult.outputFiles);

  // Copy static assets after writing bundled JS to avoid overwriting inputs.
  await copyStaticAssets(scriptEntries);
  await pruneEmptyDirectories(distDir);

  await writeManifest(manifest);
  console.log('Build complete -> dist/');
}

async function ensureManifest() {
  try {
    await fs.access(manifestFile);
  } catch {
    console.error('Missing src/manifest.json. Aborting.');
    process.exitCode = 1;
    process.exit();
  }
}

async function cleanOutput() {
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distDir, { recursive: true });
}

async function readManifest() {
  const raw = await fs.readFile(manifestFile, 'utf8');
  return JSON.parse(raw);
}

function extractManifestScriptEntries(manifest) {
  const scripts = new Set();

  if (manifest.background) {
    if (typeof manifest.background.service_worker === 'string') {
      scripts.add(manifest.background.service_worker);
    }
    if (Array.isArray(manifest.background.scripts)) {
      manifest.background.scripts.forEach((item) => scripts.add(item));
    }
  }

  if (Array.isArray(manifest.content_scripts)) {
    manifest.content_scripts.forEach((contentScript) => {
      (contentScript.js || []).forEach((item) => scripts.add(item));
    });
  }

  if (Array.isArray(manifest.sandbox)) {
    manifest.sandbox.forEach((entry) => {
      if (typeof entry.js === 'string') {
        scripts.add(entry.js);
      }
      if (Array.isArray(entry.js)) {
        entry.js.forEach((item) => scripts.add(item));
      }
    });
  }

  if (Array.isArray(manifest.webview)) {
    manifest.webview.forEach((entry) => {
      if (Array.isArray(entry.js)) {
        entry.js.forEach((item) => scripts.add(item));
      }
    });
  }

  // Support optional manual override via manifest "build" field
  // e.g. "build": { "additional_entries": ["popup/popup.js"] }
  if (
    manifest.build &&
    Array.isArray(manifest.build.additional_entries)
  ) {
    manifest.build.additional_entries.forEach((item) => scripts.add(item));
  }

  return Array.from(scripts).filter((relativePath) => {
    const lowered = relativePath.toLowerCase();
    return lowered.endsWith('.js') || lowered.endsWith('.ts');
  });
}

async function extractHtmlScriptEntries() {
  const entries = new Set();

  await walkDirectory(srcDir);

  return Array.from(entries).filter((relativePath) => {
    const lowered = relativePath.toLowerCase();
    return lowered.endsWith('.js') || lowered.endsWith('.ts');
  });

  async function walkDirectory(currentDir) {
    const dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    await Promise.all(
      dirEntries.map(async (dirent) => {
        const sourcePath = path.join(currentDir, dirent.name);
        const relativePath = path.relative(srcDir, sourcePath);

        if (dirent.isDirectory()) {
          if (EXCLUDED_DIRECTORIES.has(dirent.name)) {
            return;
          }
          await walkDirectory(sourcePath);
          return;
        }

        if (!dirent.isFile()) {
          return;
        }

        if (!dirent.name.toLowerCase().endsWith('.html')) {
          return;
        }

        const html = await fs.readFile(sourcePath, 'utf8');
        const scriptRegex =
          /<script\b[^>]*\bsrc=(["'])([^"']+)\1[^>]*>/gi;
        let match;
        while ((match = scriptRegex.exec(html)) !== null) {
          const rawSrc = match[2].trim();
          if (
            rawSrc.startsWith('http:') ||
            rawSrc.startsWith('https:') ||
            rawSrc.startsWith('//') ||
            rawSrc.startsWith('data:') ||
            rawSrc.startsWith('chrome-extension:')
          ) {
            continue;
          }
          const withoutQuery = rawSrc.split(/[?#]/)[0];
          const htmlDir = path.dirname(relativePath);
          const resolved = path.normalize(
            path.join(htmlDir, withoutQuery)
          );
          entries.add(toPosix(resolved));
        }
      })
    );
  }
}

async function runEsbuild(entryPoints) {
  return build({
    entryPoints,
    outdir: distDir,
    outbase: srcDir,
    bundle: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120'],
    sourcemap: false,
    keepNames: false,
    treeShaking: true,
    metafile: false,
    write: false,
    entryNames: '[dir]/[name]',
    chunkNames: 'chunks/[name]-[hash]',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });
}

async function writeBundledFiles(outputFiles) {
  await Promise.all(
    outputFiles.map(async (outputFile) => {
      const filePath = outputFile.path;
      await fs.mkdir(path.dirname(filePath), { recursive: true });

      if (filePath.endsWith('.js')) {
        const obfuscated = JavaScriptObfuscator.obfuscate(
          outputFile.text,
          obfuscatorOptions
        ).getObfuscatedCode();
        await fs.writeFile(filePath, obfuscated, 'utf8');
      } else {
        await fs.writeFile(filePath, outputFile.contents);
      }
    })
  );
}

async function copyStaticAssets(scriptEntries) {
  const ignoreSet = new Set(scriptEntries.map(toPosix));
  const skipFileNames = new Set([
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
  ]);
  await copyDirectory(srcDir, distDir, (relativePath) => {
    if (relativePath === 'manifest.json') {
      return false;
    }
    const lowered = relativePath.toLowerCase();
    if (ignoreSet.has(toPosix(relativePath))) {
      return false;
    }
    if (lowered.endsWith('.ts')) {
      return false;
    }
    if (
      lowered.endsWith('.js') ||
      lowered.endsWith('.mjs') ||
      lowered.endsWith('.cjs') ||
      lowered.endsWith('.jsx') ||
      lowered.endsWith('.tsx')
    ) {
      return false;
    }
    if (skipFileNames.has(relativePath)) {
      return false;
    }
    return true;
  });
}

async function writeManifest(manifest) {
  const sanitizedManifest = { ...manifest };
  if (sanitizedManifest.build) {
    delete sanitizedManifest.build;
  }
  await fs.writeFile(
    path.join(distDir, 'manifest.json'),
    JSON.stringify(sanitizedManifest, null, 2),
    'utf8'
  );
}

async function copyDirectory(from, to, includePredicate) {
  const entries = await fs.readdir(from, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      const sourcePath = path.join(from, entry.name);
      const relativePath = path.relative(srcDir, sourcePath);
      const targetPath = path.join(to, entry.name);

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRECTORIES.has(entry.name)) {
          return;
        }
        await fs.mkdir(targetPath, { recursive: true });
        await copyDirectory(
          sourcePath,
          targetPath,
          includePredicate
        );
        return;
      }

      if (!includePredicate(relativePath)) {
        return;
      }

      await fs.copyFile(sourcePath, targetPath);
    })
  );
}

function toPosix(input) {
  return input.split(path.sep).join('/');
}

async function pruneEmptyDirectories(directory, skipRoot = true) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) {
        return;
      }
      const childPath = path.join(directory, entry.name);
      await pruneEmptyDirectories(childPath, false);
    })
  );

  if (skipRoot) {
    return;
  }

  const refreshed = await fs.readdir(directory);
  if (refreshed.length === 0) {
    await fs.rmdir(directory);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
