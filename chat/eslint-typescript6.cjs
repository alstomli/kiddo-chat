const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const target = request === "typescript" ? "@typescript/typescript6" : request;
  return originalLoad.call(this, target, parent, isMain);
};
