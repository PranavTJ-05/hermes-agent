const { app, BrowserWindow, clipboard, Menu } = require('electron')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')

Menu.setApplicationMenu(null)

async function send(key) {
  const vk = key.at(-1).toUpperCase().charCodeAt(0)
  const native = '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);'
  const command = 'Add-Type -Namespace Probe -Name Keyboard -MemberDefinition \' ' + native + ' \'; ' +
    '$shell = New-Object -ComObject WScript.Shell; ' +
    'if (-not $shell.AppActivate(' + process.pid + ')) { throw "cannot activate Electron" }; ' +
    'Start-Sleep -Milliseconds 250; ' +
    (key.startsWith('^') ? '[Probe.Keyboard]::keybd_event(17, 0, 0, 0); Start-Sleep -Milliseconds 170; ' : '') +
    '[Probe.Keyboard]::keybd_event(' + vk + ', 0, 0, 0); Start-Sleep -Milliseconds 170; ' +
    '[Probe.Keyboard]::keybd_event(' + vk + ', 0, 2, 0); Start-Sleep -Milliseconds 170; ' +
    (key.startsWith('^') ? '[Probe.Keyboard]::keybd_event(17, 0, 2, 0); ' : '') +
    'Start-Sleep -Milliseconds 250'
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
  await clipboard.clear()
  await send('^c')
  const copy = await clipboard.readText()
  await setup('', false)
  await clipboard.writeText('paste me')
  await send('^v')
  const paste = await js('editor.textContent')
  await setup('cut me', true)
  await clipboard.clear()
  await send('^x')
  const cut = [await clipboard.readText(), await js('editor.textContent')]
  await setup('')
  await send('q')
  const typed = await js('editor.textContent')
  await send('^z')
  const undo = await js('editor.textContent')
  await send('^y')
  const redo = await js('editor.textContent')
  console.log(JSON.stringify({ menu, bar: win.isMenuBarVisible(), selection, copy, paste, cut, typed, undo, redo, events }))
  if (events.filter(([key, control]) => key !== 'Control' && control).length !== 6) {
    throw new Error('The runner did not deliver all six Control chords')
  }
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
