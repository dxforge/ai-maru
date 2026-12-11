import { SCROLL_EDGE, SCROLL_MAX } from './sidebarDrag'

/**
 * columns 에서 cell 의 오른쪽 경계(Canvas 끌개·`.cell-edge`)를 끌 때 한 프레임에 터미널 영역을 스크롤할 폭. `right` 는
 * 터미널 영역의 오른쪽 끝, `start` 는 끌기를 시작한 x, `x` 는 지금 포인터 x 다. 영역 끝에서 `SCROLL_EDGE` 안쪽부터
 * 스크롤하고, 더 들어갈수록 빨라져 `SCROLL_EDGE` 만큼 들어가면 `SCROLL_MAX` 다. 끌기를 시작한 자리보다 오른쪽에서만
 * 스크롤한다. 영역 끝에 붙은 경계를 잡기만 해도 넓어지면 안 되기 때문이다.
 */
export function edgeScrollStep(right: number, start: number, x: number): number {
  const from = Math.max(right - SCROLL_EDGE, start)
  if (x <= from) return 0
  return Math.ceil(SCROLL_MAX * Math.min(1, (x - from) / SCROLL_EDGE))
}

/**
 * 터미널 영역을 스크롤하는 동안 포인터 x 에 더해 셈하는 폭(`lead`)을 한 프레임(`step`)만큼 늘린 값. `scrolled` 는 끌기를
 * 시작한 뒤 터미널 영역이 스크롤된 폭, `unit` 은 폭이 바뀌는 가장 작은 폭(`.cell-edge` 는 글자 칸 폭)이다. `lead` 는
 * 스크롤된 폭보다 `step + unit` 넘게 앞서지 않는다. 폭이 상한에 닿아 터미널 영역이 더 스크롤되지 않는데 `lead` 가 계속
 * 늘면, 포인터를 되돌릴 때 늘어난 만큼 늦게 좁혀지기 때문이다.
 */
export function leadAfter(lead: number, step: number, scrolled: number, unit: number): number {
  return Math.min(lead + step, scrolled + step + unit)
}
