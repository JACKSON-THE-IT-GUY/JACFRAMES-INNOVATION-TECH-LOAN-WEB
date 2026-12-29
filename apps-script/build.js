const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const forgeDirectory = path.dirname(require.resolve("node-forge/package.json"));
const forgeLicense = fs.readFileSync(path.join(forgeDirectory, "LICENSE"), "utf8").split("        GNU GENERAL PUBLIC LICENSE")[0];
const jsbnSource = fs.readFileSync(path.join(forgeDirectory, "lib/jsbn.js"), "utf8");
const jsbnLicense = (jsbnSource.match(/\/\*[\s\S]*?\*\//g) || []).filter((comment) => /copyright/i.test(comment)).join("\n");

esbuild.buildSync({
  entryPoints: [__dirname + "/src/backend.js"],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "LoanBackend",
  target: "es2020",
  minify: true,
  outfile: __dirname + "/dist/Backend.js",
  banner: { js: `/*\n${forgeLicense}\n*/\n${jsbnLicense}\nvar self = globalThis; var navigator = { appName: "Netscape" };` },
});

fs.writeFileSync(__dirname + "/dist/Code.js",
  "function doPost(e) { return LoanBackend.doPost(e); }\nfunction verifySetup() { return LoanBackend.verifySetup(); }\n");
