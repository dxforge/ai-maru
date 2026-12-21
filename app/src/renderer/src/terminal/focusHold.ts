let held = false

/**
 * 지금 task 에서 active 가 되는 터미널이 키 입력 포커스를 가져가지 않게 한다. `maru pane foreground --no-focus` 가
 * 고른 cell 이 없던 화면에 pane 을 되돌리면 그 pane 이 active 가 된다. 그때 열려 있던 입력창이 포커스를 잃으면 닫히기
 * 때문이다. Vue 는 바뀐 상태를 같은 task 의 microtask 에서 그리므로, 다음 task 에 푼다.
 */
export function holdFocus(): void {
  held = true
  setTimeout(() => (held = false))
}

export const focusHeld = (): boolean => held
