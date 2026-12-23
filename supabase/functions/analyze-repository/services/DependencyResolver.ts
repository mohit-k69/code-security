export class DependencyResolver {
  /**
   * Parses the file content using RegEx to find local imports/requires.
   * Returns a list of absolute paths (relative to the repo root).
   * Note: The returned paths might lack extensions (e.g., .ts, .js), which the caller must handle.
   */
  public resolveDependencies(content: string, currentFilePath: string): string[] {
    const dependencies = new Set<string>();
    
    // RegEx to match `import ... from '...'` or `import '...'` or `require('...')`
    // We only care about local paths (starting with ./ or ../)
    // The second form is an import list split over several lines (`import {\n  a,\n  b\n} from './x'`),
    // which formatters produce for long lists. It only crosses names, braces, commas, `*` and
    // spaces, so it cannot run on into the next statement.
    // The length caps and the one-character whitespace below keep the search fast on any file:
    // without them a long run of spaces after `import` took seconds (it grew with the cube of
    // its length). Real import statements are far shorter than the caps.
    const importRegex = /(?:import\s+.{0,500}?\s+from\s+|import\s[\w$*{},\s]{0,4000}?\sfrom\s+|import\s+|require\s*\(\s*)['"](\.[^'"]+)['"]/g;

    // How much whitespace there is never matters to an import; a run with a line break stays a line break.
    const text = content.replace(/\s{2,}/g, (run) => (/[\n\r\u2028\u2029]/.test(run) ? "\n" : " "));

    let match;
    while ((match = importRegex.exec(text)) !== null) {
      const relativePath = match[1];
      if (relativePath.startsWith('.')) {
        const absolutePath = this.resolvePath(currentFilePath, relativePath);
        dependencies.add(absolutePath);
      }
    }

    return Array.from(dependencies);
  }

  /**
   * Resolves a relative path against the current file's path.
   * Example: resolvePath('src/components/App.tsx', '../utils/helpers') -> 'src/utils/helpers'
   */
  private resolvePath(currentFilePath: string, relativePath: string): string {
    const currentParts = currentFilePath.split('/');
    // Remove the file name itself to get the directory
    currentParts.pop();

    const relativeParts = relativePath.split('/');

    for (const part of relativeParts) {
      if (part === '.') {
        continue; // Current directory, do nothing
      } else if (part === '..') {
        if (currentParts.length > 0) {
          currentParts.pop(); // Go up one directory
        }
      } else {
        currentParts.push(part);
      }
    }

    return currentParts.join('/');
  }
}
