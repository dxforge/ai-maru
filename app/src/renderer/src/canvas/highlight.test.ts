import { describe, expect, it } from 'vitest'
import { bundledLanguages, bundledLanguagesInfo } from 'shiki/langs'
import { EXTRA_EXTENSIONS, highlightCode, languageFor, tokensHtml } from './highlight'

describe('languageFor', () => {
  it('확장자를 shiki 의 언어 id·alias 로 찾고, 대소문자를 가리지 않는다', () => {
    expect(languageFor('a.ts')).toBe('typescript')
    expect(languageFor('a.MTS')).toBe('typescript')
    expect(languageFor('a.rs')).toBe('rust')
    expect(languageFor('x.config.yml')).toBe('yaml')
    expect(languageFor('a.zsh')).toBe('shellscript')
  })

  it('마크다운 코드 블록의 언어 이름도 id·alias 로 찾는다', () => {
    expect(languageFor('js')).toBe('javascript')
    expect(languageFor('ts')).toBe('typescript')
    expect(languageFor('rust')).toBe('rust')
    expect(languageFor('Python')).toBe('python')
    expect(languageFor('c++')).toBe('cpp')
    expect(languageFor('nolang')).toBeNull()
  })

  it('shiki 에 없는 C·C++ 헤더 확장자도 고른다', () => {
    expect(languageFor('a.h')).toBe('c')
    expect(languageFor('a.hpp')).toBe('cpp')
    expect(languageFor('a.cc')).toBe('cpp')
  })

  it('shiki 에 없는 Ruby·다른 언어의 흔한 확장자와 확장자 없는 파일 이름도 고른다', () => {
    const cases: [string, string][] = [
      ['a.rake', 'ruby'],
      ['a.gemspec', 'ruby'],
      ['config.ru', 'ruby'],
      ['Rakefile', 'ruby'],
      ['Gemfile', 'ruby'],
      ['Guardfile', 'ruby'],
      ['Podfile', 'ruby'],
      ['Containerfile', 'docker'],
      ['GNUmakefile', 'make'],
      ['Jenkinsfile', 'groovy'],
      ['build.gradle', 'groovy'],
      ['a.pyi', 'python'],
      ['a.ex', 'elixir'],
      ['a.mm', 'objective-cpp'],
      ['.env', 'dotenv']
    ]
    for (const [name, lang] of cases) expect(languageFor(name), name).toBe(lang)
  })

  it('더한 표의 값은 모두 shiki 에 묶인 언어이고, 키는 shiki 의 id·alias 를 덮지 않는다', () => {
    const shikiNames = new Set(bundledLanguagesInfo.flatMap((l) => [l.id, ...(l.aliases ?? [])]))
    for (const [key, id] of Object.entries(EXTRA_EXTENSIONS)) {
      expect(bundledLanguages, key).toHaveProperty(id)
      expect(shikiNames.has(key), key).toBe(false)
    }
  })

  it('두 언어가 함께 쓰는 확장자는 고르지 않는다', () => {
    expect(languageFor('a.m')).toBeNull()
    expect(languageFor('a.pl')).toBeNull()
  })

  it('표의 파일 이름 뒤에 다른 확장자가 붙으면 그 이름으로 고르지 않는다', () => {
    expect(languageFor('Gemfile.lock')).toBeNull()
    expect(languageFor('Podfile.lock')).toBeNull()
  })

  it('이름이 `.env.`·`dockerfile.`·`containerfile.` 로 시작하면 접미사로 언어를 못 찾아도 dotenv·docker 로 고른다', () => {
    const cases: [string, string][] = [
      ['.env.local', 'dotenv'],
      ['.env.example', 'dotenv'],
      ['.ENV.Production', 'dotenv'],
      ['Dockerfile.dev', 'docker'],
      ['dockerfile.prod', 'docker'],
      ['Dockerfile.test.arm64', 'docker'],
      ['Containerfile.dev', 'docker']
    ]
    for (const [name, lang] of cases) expect(languageFor(name), name).toBe(lang)
  })

  it('`.env.` 뒤가 언어의 확장자면 그 언어로 고른다', () => {
    const cases: [string, string][] = [
      ['.env.json', 'json'],
      ['.env.js', 'javascript'],
      ['.env.yaml', 'yaml'],
      ['.env.sh', 'shellscript']
    ]
    for (const [name, lang] of cases) expect(languageFor(name), name).toBe(lang)
  })

  it('`dockerfile.` 뒤가 언어의 확장자여도 docker 로 고른다', () => {
    expect(languageFor('Dockerfile.go')).toBe('docker')
    expect(languageFor('Dockerfile.python')).toBe('docker')
    expect(languageFor('Containerfile.rb')).toBe('docker')
  })

  it('Dockerfile 별 `.dockerignore` 는 docker 로 고르지 않는다', () => {
    expect(languageFor('Dockerfile.dockerignore')).toBeNull()
    expect(languageFor('Dockerfile.dev.dockerignore')).toBeNull()
  })

  it('`.env`·`dockerfile` 로 시작해도 바로 뒤가 `.` 이 아니면 앞부분으로 고르지 않는다', () => {
    expect(languageFor('.envrc')).toBeNull()
    expect(languageFor('dockerfile_notes.txt')).toBeNull()
  })

  it('표의 키는 마크다운 코드 블록의 언어 이름으로도 찾는다', () => {
    expect(languageFor('rakefile')).toBe('ruby')
    expect(languageFor('patch')).toBe('diff')
  })

  it('확장자가 없으면 파일 이름으로 고르고, 모르면 null 이다', () => {
    expect(languageFor('Makefile')).toBe('make')
    expect(languageFor('Dockerfile')).toBe('docker')
    expect(languageFor('notes.txt')).toBeNull()
    expect(languageFor('LICENSE')).toBeNull()
    expect(languageFor('.gitignore')).toBeNull()
  })
})

describe('tokensHtml', () => {
  it('글자와 style 을 escape 하고, 줄은 줄바꿈으로 잇는다', () => {
    const html = tokensHtml([
      [{ content: '<a>&', offset: 0, htmlStyle: { '--shiki-light': '#111', color: '"x' } }],
      [],
      [{ content: 'b', offset: 0 }]
    ])
    expect(html).toBe(
      '<span style="--shiki-light:#111;color:&quot;x">&lt;a&gt;&amp;</span>\n\n<span style="">b</span>'
    )
  })
})

describe('highlightCode', () => {
  it('아는 언어는 라이트·다크 색을 함께 단 HTML 이고, 줄 수가 글자와 같다', async () => {
    const html = (await highlightCode('const a = "<"\nlet b = 1', 'a.ts'))!
    expect(html.split('\n')).toHaveLength(2)
    expect(html).toContain('--shiki-light:')
    expect(html).toContain('--shiki-dark:')
    expect(html).toContain('"&lt;"')
  })

  it('표로 찾은 언어도 shiki 가 그 문법을 읽어 강조한다', async () => {
    expect(await highlightCode('task :default do\nend', 'Rakefile')).toContain('--shiki-light:')
  })

  it('모르는 언어면 null 이다', async () => {
    expect(await highlightCode('x', 'notes.txt')).toBeNull()
  })
})
