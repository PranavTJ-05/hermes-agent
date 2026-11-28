const { app, BrowserWindow, clipboard, Menu } = require('electron')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')

Menu.setApplicationMenu(null)

async function send(key) {
  const command = '$shell = New-Object -ComObject WScript.Shell; ' +
    'if (-not $shell.AppActivate(' + process.pid + ')) { throw "cannot activate Electron" }; ' +
    'Start-Sleep -Milliseconds 250; $shell.SendKeys("' + key + '"); Start-Sleep -Milliseconds 250'
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command])
}

async function probe(menu) {
  const win = new BrowserWindow({
    title: 'Hermes Windows clipboard probe',
    titleBarStyle: 'hidden',
    titleBarOverlay: true,
    alwaysOnTop: true
  })
  if (menu === 'standard') win.setMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]))
  if (menu === 'registered') {
    const submenu = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(role => ({
      role, registerAccelerator: true
    }))
    win.setMenu(Menu.buildFromTemplate([{ label: 'Edit', submenu }]))
  }
  await win.loadURL('data:text/html,<div id="editor" contenteditable></div>')
  win.show()
  win.focus()
  await delay(250)
  const events = []
  win.webContents.on('before-input-event', (_, input) => {
    if (input.type === 'keyDown') events.push([input.key, input.control])
  })
  const js = code => win.webContents.executeJavaScript(code, true)
  async function setup(text, select = false) {
    await js('editor.focus(); editor.textContent = ' + JSON.stringify(text) + '; ' + (select
      ? 'window.getSelection().selectAllChildren(editor)'
      : 'window.getSelection().collapse(editor, editor.childNodes.length)'))
  }

  await setup('select me')
  await send('^a')
  const selection = await js('window.getSelection().toString()')
  await setup('copy me', true)
  clipboard.clear()
  await send('^c')
  const copy = clipboard.readText()
  await setup('', false)
  clipboard.writeText('paste me')
  await send('^v')
  const paste = await js('editor.textContent')
  await setup('cut me', true)
  clipboard.clear()
  await send('^x')
  const cut = [clipboard.readText(), await js('editor.textContent')]
  await setup('')
  await send('q')
  const typed = await js('editor.textContent')
  await send('^z')
  const undo = await js('editor.textContent')
  await send('^y')
  const redo = await js('editor.textContent')
  console.log(JSON.stringify({ menu, bar: win.isMenuBarVisible(), selection, copy, paste, cut, typed, undo, redo, events }))
  win.destroy()
}

app.whenReady().then(async () => {
  for (const menu of ['none', 'standard', 'registered']) await probe(menu)
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
app.on('window-all-closed', () => {})
