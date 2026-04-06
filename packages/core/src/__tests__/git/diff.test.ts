import { describe, it, expect } from 'vitest';
import { parseDiff } from '../../git/diff.js';

const SAMPLE_DIFF = `\
diff --git a/src/index.ts b/src/index.ts
index e69de29..7d2f9b8 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,1 +1,3 @@
+import { createServer } from 'http';
+
 console.log("Hello");
diff --git a/src/utils.ts b/src/utils.ts
new file mode 100644
index 0000000..f98e6c4
--- /dev/null
+++ b/src/utils.ts
@@ -0,0 +1,1 @@
+export const add = (a: number, b: number) => a + b;
`;

describe('parseDiff', () => {
  it('should parse valid git diff string', () => {
    const files = parseDiff(SAMPLE_DIFF);
    expect(files).toHaveLength(2);
    
    expect(files[0].filePath).toBe('src/index.ts');
    expect(files[0].status).toBe('modified');
    expect(files[0].additions).toBe(2);
    expect(files[0].hunks).toHaveLength(1);
    
    expect(files[1].filePath).toBe('src/utils.ts');
    expect(files[1].status).toBe('added');
    expect(files[1].additions).toBe(1);
  });

  it('should return empty array for empty string', () => {
    expect(parseDiff('')).toEqual([]);
    expect(parseDiff('   ')).toEqual([]);
  });

  it('should handle single file diff', () => {
    const singleDiff = `\
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,1 +1,2 @@
 # Title
+Description
`;
    const files = parseDiff(singleDiff);
    expect(files).toHaveLength(1);
    expect(files[0].filePath).toBe('README.md');
  });
});
