import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  CanvasGetQuery,
  CanvasGetReply,
  CanvasItem,
  CanvasListQuery,
  CanvasListReply,
  CanvasPutReply,
  CanvasRemoveQuery,
  CanvasRemoveReply
} from '../shared/canvas'
import type { ConfigRead } from '../shared/config'
import type { CommandId } from '../shared/commands'
import type { GitHead } from '../shared/git'
import type { JobView } from '../shared/job'
import type { LaunchResult, LauncherState } from '../shared/launcher'
import type { FoundPath, LinkOpenResult, PathCandidates } from '../shared/link'
import type {
  CellNewRequest,
  CloseAnswer,
  PaneForegroundRequest,
  PaneNewRequest,
  PaneReply,
  PaneTarget
} from '../shared/pane'
import type { Restore, ScreenState, ViewPrefs } from '../shared/screen'
import type { PtyOpen } from '../shared/pty'
import type { PtyStateEntry } from '../shared/pty-state'
import type { WindowTheme } from '../shared/theme'

// MessagePort 는 contextBridge 를 건너지 못해서 window.postMessage 로 넘긴다.
ipcRenderer.on('pty:port', (event, key: string) => {
  window.postMessage({ type: 'pty:port', key }, '*', event.ports)
})

ipcRenderer.on('pty:lost', () => {
  window.postMessage('pty:lost', '*')
})

const firstConfig = ipcRenderer.sendSync('config:read') as ConfigRead
let lastConfig: ConfigRead | undefined
let onConfig: ((read: ConfigRead) => void) | undefined
ipcRenderer.on('config:changed', (_event, read: ConfigRead) => {
  lastConfig = read
  onConfig?.(read)
})

const api = {
  openPty: (key: string, open: PtyOpen): void => ipcRenderer.send('pty:open', key, open),
  killPty: (key: string): void => ipcRenderer.send('pty:kill', key),
  onCommand: (cb: (id: CommandId) => void): void => {
    ipcRenderer.on('command:run', (_event, id: CommandId) => cb(id))
  },
  /**
   * `request` 는 main 이 답을 기다리는 put(`canvas.put`·MCP `canvas_put`)에만 있고, 링크·붙여넣기로 넣은 문서에는 없다.
   * 답은 `canvasReply` 로 보낸다.
   */
  onCanvasPut: (cb: (item: CanvasItem, request?: number) => void): void => {
    ipcRenderer.on('canvas:put', (_event, item: CanvasItem, request?: number) => cb(item, request))
  },
  onCanvasList: (cb: (query: CanvasListQuery, request: number) => void): void => {
    ipcRenderer.on('canvas:list', (_event, query: CanvasListQuery, request: number) =>
      cb(query, request)
    )
  },
  onCanvasGet: (cb: (query: CanvasGetQuery, request: number) => void): void => {
    ipcRenderer.on('canvas:get', (_event, query: CanvasGetQuery, request: number) =>
      cb(query, request)
    )
  },
  onCanvasRemove: (cb: (query: CanvasRemoveQuery, request: number) => void): void => {
    ipcRenderer.on('canvas:remove', (_event, query: CanvasRemoveQuery, request: number) =>
      cb(query, request)
    )
  },
  canvasReply: (
    request: number,
    reply: CanvasPutReply | CanvasListReply | CanvasGetReply | CanvasRemoveReply
  ): void => ipcRenderer.send('canvas:reply', request, reply),
  onPaneNew: (cb: (id: number, req: PaneNewRequest) => void): void => {
    ipcRenderer.on('pane:new', (_event, id: number, req: PaneNewRequest) => cb(id, req))
  },
  onPaneClose: (cb: (id: number, target: PaneTarget) => void): void => {
    ipcRenderer.on('pane:close', (_event, id: number, target: PaneTarget) => cb(id, target))
  },
  onPaneBackground: (cb: (id: number, target: PaneTarget) => void): void => {
    ipcRenderer.on('pane:background', (_event, id: number, target: PaneTarget) => cb(id, target))
  },
  onPaneForeground: (cb: (id: number, req: PaneForegroundRequest) => void): void => {
    ipcRenderer.on('pane:foreground', (_event, id: number, req: PaneForegroundRequest) =>
      cb(id, req)
    )
  },
  onCellNew: (cb: (id: number, req: CellNewRequest) => void): void => {
    ipcRenderer.on('cell:new', (_event, id: number, req: CellNewRequest) => cb(id, req))
  },
  onPaneCancel: (cb: (id: number) => void): void => {
    ipcRenderer.on('pane:cancel', (_event, id: number) => cb(id))
  },
  paneReply: (id: number, reply: PaneReply): void => ipcRenderer.send('pane:reply', id, reply),
  /**
   * `onPaneNew`·`onPaneClose`·`onPaneBackground`·`onPaneForeground`·`onCellNew` 를 단 뒤에 부른다. main 은 이것을
   * 받은 뒤에야 쌓아 둔 `pane:new`·`pane:close`·`pane:background`·`pane:foreground`·`cell:new` 를 보낸다.
   */
  paneReady: (): void => ipcRenderer.send('pane:ready'),
  gitHead: (cwd: string): Promise<GitHead | null> => ipcRenderer.invoke('git:head', cwd),
  /** main 이 pty 의 상태를 바꾸거나 지울 때마다 `cb` 를 부른다. `entry` 가 null 이면 지웠다. */
  onPtyState: (cb: (pty: string, entry: PtyStateEntry | null) => void): void => {
    ipcRenderer.on('pty:state', (_event, pty: string, entry: PtyStateEntry | null) =>
      cb(pty, entry)
    )
  },
  /** main 이 지금 든 pty 상태 전체. `onPtyState` 를 단 뒤에 부른다. */
  ptyStates: (): Promise<Record<string, PtyStateEntry>> => ipcRenderer.invoke('pty:states'),
  /** 사용자가 이 pty 의 pane 에 들어와 머물렀다. main 이 그 pty 의 done 레코드를 idle 로 바꾸고 읽지 않은 알림을 지운다. */
  ptySeen: (pty: string): void => ipcRenderer.send('pty:seen', pty),
  /**
   * 입력 focus 를 가진 pane 이 바뀌었다. 앱 창에 focus 가 없거나, 런처처럼 터미널이 아닌 요소가 키보드 focus 를 가지거나,
   * `notification.seen-ms` 가 `false` 면 null 이다. main 은 이 pty 에 오는 알림을 들지 않고, 새로 done 이 된 레코드를 바로 idle 로
   * 바꾼다.
   */
  ptyViewed: (pty: string | null): void => ipcRenderer.send('pty:viewed', pty),
  /** 사용자가 이 pty 의 데스크톱 알림을 눌렀다. renderer 가 그 pane(job 이면 job 의 cell)을 선택한다. */
  onPaneSelect: (cb: (target: { pty: string }) => void): void => {
    ipcRenderer.on('pane:select', (_event, target: { pty: string }) => cb(target))
  },
  /** main 이 job 표를 바꿀 때마다(듣는 포트가 바뀔 때 포함) 전체 목록으로 `cb` 를 부른다. */
  onJobs: (cb: (jobs: JobView[]) => void): void => {
    ipcRenderer.on('jobs:changed', (_event, jobs: JobView[]) => cb(jobs))
  },
  /** main 이 지금 든 job 전체. `onJobs` 를 단 뒤에 부른다. */
  jobs: (): Promise<JobView[]> => ipcRenderer.invoke('jobs:list'),
  /** 도는 job 이면 main 이 확인 창을 띄운 뒤 끈다. 끝난 job 은 목록에서 지운다. */
  killJob: (pty: string): Promise<void> => ipcRenderer.invoke('job:kill', pty),
  /** 터미널 링크를 연다. 상대경로는 `ptyId` 의 foreground 프로세스의 cwd 기준이다. */
  openLink: (text: string, ptyId: string): Promise<LinkOpenResult> =>
    ipcRenderer.invoke('link:open', text, ptyId),
  /** 줄을 넘어 이어 붙인 경로 후보마다 있는 가장 긴 것. 상대경로는 `openLink` 와 같은 기준으로 푼다. */
  longestExistingPaths: (groups: PathCandidates[], ptyId: string): Promise<FoundPath[]> =>
    ipcRenderer.invoke('link:longest-existing', groups, ptyId),
  /** 붙이거나 끌어다 놓은 파일 가운데 이미지를 `ptyId` 의 cell 의 Canvas 문서로 넣는다. */
  pasteFilesToCanvas: (ptyId: string, paths: string[]): void =>
    ipcRenderer.send('canvas:paste-files', ptyId, paths),
  /** 클립보드에 이미지가 있으면 `ptyId` 의 cell 의 Canvas 문서로 넣는다. */
  pasteClipboardToCanvas: (ptyId: string): void =>
    ipcRenderer.send('canvas:paste-clipboard', ptyId),
  copyImage: (png: Uint8Array): Promise<void> => ipcRenderer.invoke('canvas:copy-image', png),
  /** Canvas 문서를 클립보드에 쓴다. `html` 이 있으면 `text` 와 함께 싣는다. */
  copyDoc: (text: string, html?: string): Promise<void> =>
    ipcRenderer.invoke('canvas:copy-doc', text, html),
  /** 저장 대화상자를 기본 이름 `name` 으로 열고, 고른 경로에 `data` 를 쓴다. 저장했으면 true, 취소했으면 false 다. */
  saveDoc: (name: string, data: string | Uint8Array): Promise<boolean> =>
    ipcRenderer.invoke('canvas:save-doc', name, data),
  setWindowPath: (path: string): void => ipcRenderer.send('window:path', path),
  /** 다른 앱이 활성이어도 앱을 활성화하고 이 창을 key 로 만든다. */
  activateWindow: (): void => ipcRenderer.send('window:activate'),
  saveScreen: (screen: ScreenState): void => ipcRenderer.send('screen:state', screen),
  /** 앱이 뜬 뒤 첫 문서만 되살릴 것을 받는다. 다음 문서는 null 을 받아 빈 workspace 로 시작한다. */
  restoreScreen: (): Promise<Restore | null> => ipcRenderer.invoke('screen:restore'),
  /** 첫 화면을 그리기 전에 읽도록 동기로 받는다. */
  viewPrefs: ipcRenderer.sendSync('screen:prefs') as ViewPrefs,
  /** 첫 화면을 기본 글꼴로 그렸다가 다시 맞추지 않게 동기로 받는다. */
  config: firstConfig,
  /** `config` 다음에 main 이 읽은 값마다 `cb` 를 부른다. 등록하기 전에 온 값이 있으면 그 가운데 마지막 값으로 바로 부른다. */
  onConfig: (cb: (read: ConfigRead) => void): void => {
    onConfig = cb
    if (lastConfig) cb(lastConfig)
  },
  restart: (): void => ipcRenderer.send('app:restart'),
  launcherState: (): Promise<LauncherState> => ipcRenderer.invoke('launcher:read'),
  /** `dir` 이 디렉토리면 런처의 최근 목록 맨 앞에 두고 `command` 를 기억한다. 아니면 이유를 준다. */
  launched: (dir: string, command: string): Promise<LaunchResult> =>
    ipcRenderer.invoke('launcher:launched', dir, command),
  /** 최근 목록은 그대로 두고 `command` 만 기억한다. */
  launchedCommand: (command: string): Promise<void> =>
    ipcRenderer.invoke('launcher:command', command),
  forgetLaunch: (dir: string): Promise<LauncherState> => ipcRenderer.invoke('launcher:forget', dir),
  /** 셸을 띄울 수 없는 디렉토리면 그 이유를 돌려준다. */
  notDirectory: (dir: string): Promise<string | null> =>
    ipcRenderer.invoke('launcher:not-directory', dir),
  /** `dir` 의 하위 디렉토리 이름. 읽지 못하면 빈 목록이다. */
  listDirs: (dir: string): Promise<string[]> => ipcRenderer.invoke('launcher:dirs', dir),
  /** `pane` 이 보이는 `pty` 에서 셸 말고 도는 프로그램이 있으면 main 이 확인 창을 띄운다. */
  confirmClosePane: (target: { pane: string; pty: string }): Promise<CloseAnswer> =>
    ipcRenderer.invoke('pane:confirm-close', target),
  /** `workspaceId` 의 pane 가운데 프로그램이 도는 것이 있거나, 그 workspace 의 cell 에 끝나지 않은 job 이 있으면 main 이 확인 창을 띄운다. */
  confirmCloseWorkspace: (workspaceId: string): Promise<CloseAnswer> =>
    ipcRenderer.invoke('workspace:confirm-close', workspaceId),
  applyTheme: (theme: WindowTheme): void => ipcRenderer.send('theme:apply', theme),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  // dev 서버로 띄우면 Electron 이 끝날 때 dev 서버도 끝나, 다시 뜬 앱이 renderer 를 불러올 곳이 없다.
  canRestart: !process.env.ELECTRON_RENDERER_URL,
  // e2e 는 DOM renderer 만 그리는 행(`.xterm-rows`)·고른 영역(`.xterm-selection`)을 재는 테스트에서 켠다.
  webgl: !process.env.MARU_DOM_RENDERER,
  home: process.env.HOME,
  shell: process.env.SHELL
}

export type MaruApi = typeof api

contextBridge.exposeInMainWorld('maru', api)
