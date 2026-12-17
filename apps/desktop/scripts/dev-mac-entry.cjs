const { join } = require("node:path");

// Launch Services starts apps in /, not the desktop workspace.
process.chdir(join(__dirname, ".."));
require("electron").app.setAppPath(join(process.cwd(), "dist-electron"));
require("../dist-electron/main.js");
