// @ts-check
// The few path patterns people type for excluded files: "dist/**", "**/x.test.js", "src/a.js".
// Node's own path.matchesGlob is still experimental and prints a warning on every start.
/**
 * @param {string} pattern
 * @returns {RegExp}
 */
function toRegExp(pattern) {
  const source = pattern
    .replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
    .replaceAll(/\*\*\/|\*\*|\*|\?/g, (token) => {
      if (token === "**/") return "(?:.*/)?";
      if (token === "**") return ".*";
      return token === "*" ? "[^/]*" : "[^/]";
    });
  return new RegExp(`^${source}$`);
}

/**
 * A pattern matches the whole path. A plain folder name ("dist" or "dist/") matches everything in it.
 * @param {string} file Posix path inside the repo.
 * @param {string} pattern
 * @returns {boolean}
 */
export function matchesGlob(file, pattern) {
  const trimmed = pattern.trim().replace(/^\.?\//, "").replace(/\/$/, "");
  if (trimmed === "") return false;
  return file === trimmed || file.startsWith(`${trimmed}/`) || toRegExp(trimmed).test(file);
}

/**
 * @param {string} file
 * @param {readonly string[]} patterns
 * @returns {boolean}
 */
export function matchesAny(file, patterns) {
  return patterns.some((pattern) => matchesGlob(file, pattern));
}
