import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { available, enabledIn, menuSections, type CommandId } from '../shared/commands'
import type { ScreenState } from '../shared/screen'
import { menuCommandKeys, menuKeys, toAccelerator, type MenuRole } from '../shared/shortcuts'

const separator: MenuItemConstructorOptions = { type: 'separator' }

function role(r: MenuRole): MenuItemConstructorOptions {
  const keys = menuKeys(r)
  return { role: r, accelerator: keys && toAccelerator(keys) }
}

// Electron 44 의 togglefullscreen role 은 macOS 메뉴에 같은 항목을 두 번 보인다(electron#49048).
const fullScreen: MenuItemConstructorOptions = {
  label: 'Toggle Full Screen',
  accelerator: toAccelerator(menuKeys('toggle-full-screen')!),
  click: (_item, win) => {
    if (win instanceof BrowserWindow) win.setFullScreen(!win.isFullScreen())
  }
}

/** 보기(`mode`)가 바뀌면 다시 부른다. 보기마다 켜지는 항목과 그 키(`menuCommandKeys`)가 다르기 때문이다. */
export function installCommandMenu(
  run: (id: CommandId) => void,
  can: Parameters<typeof available>[1],
  mode: ScreenState['viewMode']
): void {
  const commandItems = (menu: 'app' | 'file' | 'view'): MenuItemConstructorOptions[] =>
    menuSections(menu, can).flatMap((section, i) => [
      ...(i ? [separator] : []),
      ...section.map((c): MenuItemConstructorOptions => {
        const keys = menuCommandKeys(c, mode)
        return {
          id: c.id,
          label: c.title,
          enabled: enabledIn(c, mode),
          accelerator: keys && toAccelerator(keys),
          click: () => run(c.id)
        }
      })
    ])
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        submenu: [
          role('about'),
          separator,
          role('services'),
          separator,
          role('hide'),
          role('hideOthers'),
          role('unhide'),
          separator,
          ...commandItems('app'),
          role('quit')
        ]
      },
      { role: 'fileMenu', submenu: commandItems('file') },
      {
        role: 'editMenu',
        submenu: [
          role('undo'),
          role('redo'),
          separator,
          role('cut'),
          role('copy'),
          role('paste'),
          role('pasteAndMatchStyle'),
          role('delete'),
          role('selectAll'),
          separator,
          { label: 'Speech', submenu: [role('startSpeaking'), role('stopSpeaking')] }
        ]
      },
      {
        role: 'viewMenu',
        submenu: [
          ...commandItems('view'),
          separator,
          ...(app.isPackaged ? [] : [role('toggleDevTools'), separator]),
          fullScreen
        ]
      },
      {
        role: 'windowMenu',
        submenu: [role('minimize'), role('zoom'), separator, role('front')]
      }
    ])
  )
}
