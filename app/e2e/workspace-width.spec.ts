import {
  activeTerminal,
  clickMenu,
  expect,
  expectCols,
  newWorkspace,
  readState,
  restartWith,
  test,
  toggleView
} from './app'

test('재시작 뒤 cell 의 pane 폭이 남고, 80 으로 돌아온 cell 은 폭을 저장하지 않는다', async ({
  launch,
  dataDir
}) => {
  const first = await launch()
  const { app, page } = first
  await toggleView(first, 'columns')
  await clickMenu(app, 'widen-cell')
  await expectCols(page, 100)
  await newWorkspace(first, 2)
  await clickMenu(app, 'widen-cell')
  await expectCols(page, 100)
  await clickMenu(app, 'narrow-cell')
  await expectCols(page, 80)

  await restartWith(app)
  const saved = readState(dataDir)
  expect(saved.cells.rows.map((c: object) => 'paneCols' in c)).toEqual([true, false])

  const { app: againApp, page: again } = await launch()
  await expect(again.locator('.terminals')).toHaveClass(/columns/)
  await expectCols(again, 80)
  await clickMenu(againApp, 'previous-cell')
  await activeTerminal(again)
  await expectCols(again, 100)
})
