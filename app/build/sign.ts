import { signAsync } from '@electron/osx-sign'

type Options = Parameters<typeof signAsync>[0]

/**
 * electron-builder 의 `mac.sign` 훅. `MARU_SIGN_IDENTITY` 는 `codesign --sign` 이 받는 인증서 이름이나 SHA-1 이다.
 *
 * 인증서를 electron-builder 의 `identity` 로 넘기지 않는다. electron-builder 는 키체인에서 신뢰된 인증서만
 * 찾아서, 신뢰 설정을 하지 않은 자체 서명 인증서를 쓰지 못한다. `codesign` 은 신뢰하지 않은 인증서도 받는다.
 */
export async function sign(options: Options): Promise<void> {
  const identity = process.env.MARU_SIGN_IDENTITY || '-'
  console.log(`  • signing identity: ${identity === '-' ? 'ad-hoc' : identity}`)
  await signAsync({ ...options, identity })
}
