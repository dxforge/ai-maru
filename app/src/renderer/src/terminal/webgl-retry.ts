// 원인이 곧 지나가면 바로 돌아오도록 첫 간격을 짧게 두고, 원인이 남으면 덜 자주 다시 붙이도록 간격을 늘린다.
// 횟수를 묶는 것은 한도 초과처럼 원인이 남으면 다시 붙일 때마다 다른 터미널의 context 를 밀어낼 수 있기 때문이다.
export const WEBGL_RETRY_DELAYS_MS = [1_000, 5_000, 30_000]
// 다시 붙인 WebGL 이 이만큼 잃지 않으면 원인이 지나간 것으로 보고 횟수를 처음부터 센다. 보이는 채로 오래 둔 터미널이
// 몇 시간 간격으로 잃는 것까지 같은 횟수로 세면 결국 DOM renderer 로 남기 때문이다. 간격을 다 쓰는 시간(36초)보다 넉넉히 길게
// 잡은 값이고, 잰 근거는 없다.
export const WEBGL_STABLE_MS = 5 * 60_000

export class WebglRetry {
  blocked = false
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly retry: () => void) {}

  // context 를 잃었을 때와 붙이지 못했을 때를 같이 센다. 다시 붙일 때 GPU 가 아직 돌아오지 않았으면
  // `loadAddon` 이 던지는데, 그때 멈추면 남은 횟수를 쓰지 못한다.
  failed(): void {
    clearTimeout(this.stableTimer)
    this.blocked = true
    const delay = WEBGL_RETRY_DELAYS_MS[this.failures++]
    if (delay === undefined) return
    this.timer = setTimeout(() => {
      this.blocked = false
      this.retry()
    }, delay)
  }

  attached(): void {
    clearTimeout(this.stableTimer)
    if (this.failures === 0) return
    this.stableTimer = setTimeout(() => {
      this.failures = 0
    }, WEBGL_STABLE_MS)
  }

  reset(): void {
    this.blocked = false
    this.failures = 0
    clearTimeout(this.timer)
    clearTimeout(this.stableTimer)
  }
}
