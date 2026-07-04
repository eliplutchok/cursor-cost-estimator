// Polyfill the global `File` class for Node < 20 so @vscode/vsce (which pulls in
// undici) can be loaded. Preloaded via `node --require` before running vsce.
if (typeof globalThis.File === "undefined") {
  const { Blob } = require("node:buffer");
  globalThis.File = class File extends Blob {
    constructor(bits, name, options = {}) {
      super(bits, options);
      this.name = String(name);
      this.lastModified = options.lastModified ?? Date.now();
    }
  };
}
