/**
 * 信任栅栏适配层的测试：DSH 0.3.0-rc.1 把 `requestRejection(req)` 换成了
 * `admit(request)`，这里钉住三个不能错的点 ——
 *
 *   1. 状态码原样透传（403 才是拒绝，401 交给本地判据）
 *   2. `admit()` 放行时认领的 Peer 必须 dispose，否则每个请求漏一个
 *   3. 两种接口都在时以 `admit` 为准；服务抛错不能让请求崩掉
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRejectionProbe } from '../src/host/fence.js'

/** 造一个最小的「像 IncomingMessage 的」请求。 */
function request(overrides = {}) {
  return {
    method: 'GET',
    url: '/railkeeper/api/health',
    headers: { host: '127.0.0.1:1234' },
    socket: { destroyed: false },
    ...overrides,
  }
}

test('fence：admit 返回 peer 时放行，并且把 peer 释放掉', async () => {
  let disposed = 0
  let seen
  const probe = createRejectionProbe(() => ({
    admit: (req) => {
      seen = req
      return { peer: { dispose: async () => { disposed += 1 } } }
    },
  }))

  assert.equal(probe(request()), undefined)
  assert.equal(seen.headers.host, '127.0.0.1:1234')
  assert.match(seen.url, /^http:\/\/127\.0\.0\.1:1234\/railkeeper\/api\/health$/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(disposed, 1, '放行也必须释放 Peer')
})

test('fence：admit 的 403 / 401 / 503 原样透传', () => {
  for (const status of [401, 403, 503]) {
    const probe = createRejectionProbe(() => ({ admit: () => ({ rejection: status }) }))
    assert.equal(probe(request()), status)
  }
})

test('fence：admit 优先于旧的 requestRejection', () => {
  const probe = createRejectionProbe(() => ({
    admit: () => ({ rejection: 403 }),
    requestRejection: () => 401,
  }))
  assert.equal(probe(request()), 403)
})

test('fence：只有旧接口时退回 requestRejection（0.2.x）', () => {
  const probe = createRejectionProbe(() => ({ requestRejection: () => 403 }))
  assert.equal(probe(request()), 403)
})

test('fence：服务没提供 / 抛错 / 既无接口时都不拒绝', () => {
  assert.equal(createRejectionProbe(() => undefined)(request()), undefined)
  assert.equal(createRejectionProbe(() => { throw new Error('boom') })(request()), undefined)
  assert.equal(createRejectionProbe(() => ({}))(request()), undefined)
  assert.equal(createRejectionProbe(() => ({
    admit: () => { throw new Error('service exploded') },
  }))(request()), undefined)
  assert.equal(createRejectionProbe(() => ({
    requestRejection: () => { throw new Error('service exploded') },
  }))(request()), undefined)
})

test('fence：peer.dispose 同步抛错也不影响这一次请求的结论', () => {
  const probe = createRejectionProbe(() => ({
    admit: () => ({ peer: { dispose: () => { throw new Error('dispose failed') } } }),
  }))
  assert.equal(probe(request()), undefined)
})
