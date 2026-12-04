// Copied from the drizzle, mikroorm and typeorm packages' src/path.ts, which share
// it by copy. Keep the copies the same.

const { existsSync } = require('node:fs');
const { dirname, join } = require('node:path');

let cachedProjectRoot;

/**
 * Finds the project root by walking up from `process.cwd()` looking for `tsconfig.json`.
 *
 * In deployed environments, `process.cwd()` may not be the project root
 * (e.g., `cd .amplify-hosting/compute/default/ && node app.js`).
 * Walking up to find `tsconfig.json` — which is never copied to deployment directories —
 * gives us the real project root.
 *
 * The result is cached since the project root doesn't change during a process's lifetime.
 *
 * @return {string}
 */
function findProjectRoot() {
    if (cachedProjectRoot !== undefined) {
        return cachedProjectRoot;
    }
    let projectRoot = process.cwd();
    for (let d = projectRoot; d !== dirname(d); d = dirname(d)) {
        if (existsSync(join(d, 'tsconfig.json'))) {
            projectRoot = d;
            break;
        }
    }
    cachedProjectRoot = projectRoot;
    return projectRoot;
}

/**
 * Resolves a file path from a stack trace to a correct absolute path.
 *
 * When compiled JS is relocated (e.g., postbuild copies `dist/` to a deployment directory),
 * source-map-resolved paths become incorrect because the relative `sources` entries in
 * `.map` files resolve against the new location instead of the original project.
 *
 * This extracts the `src/`-relative portion and reconstructs the path using the real
 * project root. A path to a file that exists is already right, since it is the file V8
 * ran or the source its map names, so it is kept. For a path inside the project root, the
 * `src/` is looked for below the root only: a directory above it can also be named `src`
 * (`/usr/src/app`, `~/src/shop`), and taking that one would graft the root's own parents
 * back onto the root.
 *
 * @param {string} raw - A stack trace entry like "/wrong/path/src/routes/admin.ts:12:15"
 * @return {string} The resolved path like "/project/root/src/routes/admin.ts:12:15"
 */
function resolveFilePath(raw) {
    // Split off :line:column suffix
    const match = raw.match(/^(.*?):(\d+:\d+)$/);
    if (!match) {
        return raw;
    }
    const [, filePath, lineCol] = match;
    const projectRoot = findProjectRoot();
    const belowRoot = filePath.startsWith(`${projectRoot}/`) ? projectRoot.length + 1 : 0;
    const srcIdx = filePath.indexOf('src/', belowRoot);
    if (srcIdx < 0) {
        return raw;
    }
    const resolved = existsSync(filePath) ? filePath : `${projectRoot}/${filePath.substring(srcIdx)}`;
    return `${applyWslPrefix(resolved)}:${lineCol}`;
}

/**
 * Prefixes an absolute path with the WSL network path when running inside WSL.
 *
 * Inside WSL, absolute paths like `/home/user/project/...` can't be resolved
 * from Windows-side tooling (e.g., clickable links in dashboards or VS Code).
 * The `WSL_DISTRO_NAME` env var is always set inside WSL, and the path format
 * `//wsl.localhost/<distro>/...` makes paths accessible from Windows.
 *
 * @param {string} filePath
 * @return {string}
 */
function applyWslPrefix(filePath) {
    const distro = process.env.WSL_DISTRO_NAME;
    if (distro) {
        return `//wsl.localhost/${distro}${filePath}`;
    }
    return filePath;
}

/** @internal Exposed for testing only */
function _resetProjectRootCache() {
    cachedProjectRoot = undefined;
}

module.exports = { findProjectRoot, resolveFilePath, applyWslPrefix, _resetProjectRootCache };
