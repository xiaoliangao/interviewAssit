const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const IN = process.argv[process.argv.length - 2];
const OUT = process.argv[process.argv.length - 1];
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, images: true, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  try {
    await win.loadFile(IN);
    const buf = await win.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, margins: { marginType: 'none' },
    });
    fs.writeFileSync(OUT, buf);
    console.log(`ok ${buf.length}`);
    app.exit(0);
  } catch (e) {
    console.log(`fail ${e.message}`);
    app.exit(1);
  }
});
