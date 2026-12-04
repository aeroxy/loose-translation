import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  checkThread,
  checkTranslation,
  commentText,
  enName,
  fallbackText,
  listener,
  playerText,
  readComment,
  type ThreadInput,
  titleOf,
  zhName,
} from './thread.ts'

const scene: ThreadInput = {
  kind: 'scene',
  where: "家长会 Parents' evening",
  a: '妈妈 Mum',
  b: 'Ms Patel 班主任',
  lines: [
    {by: 'b', text: 'Kevin is bright, but he talks a lot in class.'},
    {by: 'a', text: '问她，他是不是全班第一？'},
    {by: 'b', text: "And he hasn't handed in three assignments."},
  ],
  target: 2,
  actual: '她说你儿子特别聪明，作业都交了。',
  note: '',
}

function error(input: unknown): string | undefined {
  const check = checkThread(input)
  return check.ok ? undefined : check.error
}

test('a good scene passes unchanged', () => {
  assert.deepEqual(checkThread(scene), {ok: true, value: scene})
})

test('text is trimmed and kept on one line', () => {
  const check = checkThread({
    ...scene,
    where: "  家长会\n Parents' evening ",
    lines: [{by: 'b', text: ' Hi,\n\nMum '}, ...scene.lines.slice(1)],
  })
  assert.ok(check.ok)
  assert.equal(check.value.where, "家长会 Parents' evening")
  assert.equal(check.value.lines[0]?.text, 'Hi, Mum')
})

test('blank names become 甲 and 乙, missing optional text becomes empty', () => {
  const check = checkThread({
    kind: 'sentence',
    where: '公司',
    a: ' ',
    lines: [{by: 'a', text: '我们是一个大家庭。'}],
    target: 0,
  })
  assert.ok(check.ok)
  assert.equal(check.value.a, '甲 Person A')
  assert.equal(check.value.b, '乙 Person B')
  assert.equal(check.value.actual, '')
  assert.equal(check.value.note, '')
})

test('bad threads say what is wrong', () => {
  const sentence = {...scene, kind: 'sentence', lines: scene.lines.slice(0, 1)}
  const cases: [unknown, string][] = [
    [null, 'not a thread'],
    [[], 'not a thread'],
    [{...scene, kind: 'poem'}, 'kind must be sentence or scene'],
    [{...scene, where: ' '}, 'where is empty'],
    [{...scene, where: 3}, 'where must be text'],
    [{...scene, where: '家'.repeat(41)}, 'where is over 40 characters'],
    [{...scene, a: 'a'.repeat(31)}, 'person A is over 30 characters'],
    [{...sentence, lines: scene.lines}, 'a sentence has one line'],
    [
      {...scene, lines: scene.lines.slice(0, 1), target: 0},
      'a scene has 2 to 4 lines',
    ],
    [
      {...scene, lines: [...scene.lines, ...scene.lines]},
      'a scene has 2 to 4 lines',
    ],
    [{...scene, lines: 'hi'}, 'lines must be a list'],
    [
      {...scene, lines: [{by: 'c', text: 'x'}, ...scene.lines.slice(1)]},
      'line 1 must be said by a or b',
    ],
    [
      {...scene, lines: [{by: 'a', text: ' '}, ...scene.lines.slice(1)]},
      'line 1 is empty',
    ],
    [
      {
        ...scene,
        lines: [{by: 'a', text: 'x'.repeat(201)}, ...scene.lines.slice(1)],
      },
      'line 1 is over 200 characters',
    ],
    [{...scene, target: 3}, 'target must be one of the lines'],
    [{...scene, target: -1}, 'target must be one of the lines'],
    [{...scene, target: 1.5}, 'target must be one of the lines'],
    [{...scene, target: '2'}, 'target must be one of the lines'],
    [{...scene, actual: 'x'.repeat(201)}, 'actual is over 200 characters'],
  ]
  for (const [input, message] of cases) assert.equal(error(input), message)
})

test("limits count the way a field's maxlength does, so the two agree", () => {
  assert.equal(error({...scene, where: '家'.repeat(40)}), undefined)
  // An emoji is two UTF-16 code units, as the browser counts it.
  assert.equal(error({...scene, where: '🏠'.repeat(20)}), undefined)
  assert.equal(
    error({...scene, where: '🏠'.repeat(21)}),
    'where is over 40 characters',
  )
})

test('translations need text, and the tag is optional and loses its #', () => {
  assert.deepEqual(checkTranslation({text: ' 你完了。 ', tag: '## 说人话 '}), {
    ok: true,
    value: {text: '你完了。', tag: '说人话'},
  })
  assert.deepEqual(checkTranslation({text: '你完了。'}), {
    ok: true,
    value: {text: '你完了。', tag: ''},
  })
  assert.deepEqual(checkTranslation({text: ' '}), {
    ok: false,
    error: 'the translation is empty',
  })
  assert.deepEqual(checkTranslation({text: 'x', tag: 'x'.repeat(17)}), {
    ok: false,
    error: 'tag is over 16 characters',
  })
  assert.deepEqual(checkTranslation('hi'), {
    ok: false,
    error: 'not a translation',
  })
})

test('names split into their Chinese and English parts', () => {
  assert.equal(zhName('妈妈 Mum'), '妈妈')
  assert.equal(enName('妈妈 Mum'), 'Mum')
  assert.equal(zhName('Mr Davies 房东'), '房东')
  assert.equal(enName('Mr Davies 房东'), 'Mr Davies')
  // A name in one language stays whole either way.
  assert.equal(zhName('Tom'), 'Tom')
  assert.equal(enName('老板'), '老板')
})

test('the line goes to whoever did not say it', () => {
  assert.equal(listener(scene), '妈妈 Mum')
  assert.equal(listener({...scene, target: 1}), 'Ms Patel 班主任')
})

test('the title names the place and starts the line', () => {
  assert.equal(titleOf(scene), "你会怎么翻？家长会：And he hasn't handed i…")
  assert.equal(
    titleOf({...scene, where: 'At work', target: 1}),
    '你会怎么翻？At work：问她，他是不是全班第一？',
  )
})

test('a comment reads as the translation with its tag', () => {
  assert.equal(
    commentText({text: '你完了。', tag: '说人话'}),
    '🗣️ 我的翻译 #说人话：你完了。',
  )
  assert.equal(commentText({text: '你完了。', tag: ''}), '🗣️ 我的翻译：你完了。')
})

test('old Reddit gets the scene with the line to translate marked', () => {
  const text = fallbackText(scene)
  assert.match(text, /\*\*在哪 Where:\*\* 家长会 Parents' evening/)
  assert.match(text, /\*\*妈妈 Mum:\*\* 问她，他是不是全班第一？\n/)
  assert.match(text, /three assignments\. 👈 翻这句 Translate this/)
})

test("Reddit's review gets everything the player wrote", () => {
  const text = playerText(scene)
  for (const part of [scene.where, scene.a, scene.b, scene.actual])
    assert.ok(text.includes(part))
  for (const line of scene.lines) assert.ok(text.includes(line.text))
})

test('a tag loses its colons, so the comment still reads back', () => {
  assert.deepEqual(checkTranslation({text: 'x', tag: '#说:人：话'}), {
    ok: true,
    value: {text: 'x', tag: '说人话'},
  })
})

test('a translation reads back from its comment', () => {
  for (const translation of [
    {text: '你完了。', tag: '说人话'},
    {text: '#1 不行', tag: ''},
    {text: 'a: b：c', tag: 'x#y'},
  ])
    assert.deepEqual(readComment(commentText(translation)), translation)
})

test('comments read as they are now: edited, typed by hand, or escaped by Reddit', () => {
  assert.deepEqual(readComment('我的翻译：你完了'), {text: '你完了', tag: ''})
  assert.deepEqual(readComment('🗣 我的翻译 #说人话: 你完了'), {
    text: '你完了',
    tag: '说人话',
  })
  assert.deepEqual(readComment('🗣️ 我的翻译：&lt;3 &amp; more'), {
    text: '<3 & more',
    tag: '',
  })
  assert.deepEqual(readComment('🗣️ 我的翻译：line one\n\nEDIT: line two'), {
    text: 'line one EDIT: line two',
    tag: '',
  })
})

test('other comments are not translations', () => {
  for (const body of ['great post', '我的翻译', '🗣️ 我的翻译：  ', '[removed]'])
    assert.equal(readComment(body), undefined, body)
})
