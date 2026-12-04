import { run, test } from './app'

test('XTVERSION 질의에 ai-maru 라고 답한다', async ({ launch }) => {
  const { page } = await launch()
  await run(
    page,
    `stty raw -echo; printf '\\e[>q'; perl -e 'alarm 5; sysread STDIN,$b,64; $b =~ s/\\e/ESC/g; print "got:$b:end"'; stty sane`,
    'got:ESCP>|ai-maruESC\\:end'
  )
})
