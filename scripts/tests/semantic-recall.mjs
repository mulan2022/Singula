import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Embeddings } from '../../gateway/src/embedding.js'

const worker = new Embeddings()
const request = (kind, ...items) => new Promise(resolve => {
  const requestId = randomUUID()
  worker.request(worker, { kind, requestId, items }, response => {
    assert.equal(response.requestId, requestId)
    assert.equal(response.pipeline, 'embeddinggemma-2/768/mean-search-v1')
    resolve(response.vectors)
  })
})
const similarity = (x, y) => x.reduce((sum, v, i) => sum + v * y[i], 0)
try {
  assert.equal(await request('text', 'a'.repeat(901)), null)
  assert.equal(await request('image', 'http://localhost'), null)
  assert.equal(await request('query', 'foo', 'bar'), null)
  if (process.argv[2]) {
    assert.deepEqual(await request('ready'), [])
    const [pet, commute] = await request('text', '我养了一只很可爱的小狗', '早晨坐巴士去公司')
    const [dog, bus] = await Promise.all(['dog', 'bus'].map(async name => {
      const [v] = await request('image', readFileSync(join(process.argv[2], name + '.jpg')).toString('base64'))
      return v
    }))
    for (const [query, photo, other, text, distractor] of [
      ['我家宠物的照片', dog, bus, pet, commute], ['一辆公交车', bus, dog, commute, pet],
    ]) {
      const [q] = await request('query', query)
      for (const v of [q, photo, text]) {
        assert.equal(v.length, 768)
        assert.ok(Math.abs(similarity(v, v) - 1) < 0.001)
      }
      const scores = [photo, other, text, distractor].map(v => similarity(q, v))
      console.log(query, scores)
      assert.ok(scores[0] > scores[1] && scores[2] > scores[3])
    }
  }
  console.log('PASS embedding protocol' + (process.argv[2] ? ' and offline image/text retrieval' : ''))
} finally { worker.close() }
