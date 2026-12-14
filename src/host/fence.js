/**
 * dsh-railkeeper —— DSH 浏览器信任栅栏的版本适配层。
 *
 * 内核 **0.3.0-rc.1** 起 `ctx.connection.requestRejection(req)` 被移除，换成
 *
 *     ctx.connection.admit(request: ConnectionTrustRequest): PeerAdmission
 *     type PeerAdmission = { peer: PeerScope } | { rejection: 401 | 403 | 503 }
 *
 * 语义与旧接口一致，且是新版唯一的权威判据：
 *
 *     admit() {
 *       if (!isTrustedRequest(request)) return { rejection: 403 }   // Host / Origin 栅栏
 *       if (disposed) return { rejection: 401 }                     // 可信但未认证
 *       return authentication.authenticate(request)                 // { peer } 或 { rejection }
 *     }
 *
 * 两条实现细节必须照做，否则不是同一个东西：
 *
 *   1. **放行要 dispose**：`admit()` 成功时真的认领了一个 Peer（挂在调用方 ctx 上），
 *      不释放就是每个请求漏一个 Peer。旧接口只回一个状态码，没有这一层。
 *   2. **请求形状**：`ConnectionTrustRequest` 要的是 `headers` / `method` / `url` /
 *      `socket`，`url` 是绝对地址（Host 头 + 原始 target）。
 *
 * 状态码沿用旧语义，由 `routes.js` 决定去留：403 是栅栏拒绝；401（可信但未认证）
 * 交给本地回环判据 —— 桌面端页面由 `dsh-app://` 加载，与 `127.0.0.1` 不同源，
 * 它的 fetch 不一定带得上 auth cookie，一律拒会把界面读数整个掐死。
 */

/**
 * @typedef {object} ConnectionLike
 * @property {(request: object) => ({ peer?: { dispose?: () => unknown } } | { rejection?: number })} [admit]
 * @property {(req: import('node:http').IncomingMessage) => number | undefined} [requestRejection]
 */

/**
 * 造一个「这道请求该不该拒、以什么状态码拒」的探测函数。
 *
 * @param {() => ConnectionLike | undefined} readConnection 读当前 connection 服务（可能还没提供）
 * @returns {(req: import('node:http').IncomingMessage) => number | undefined} 非 undefined 表示应以此状态码拒绝
 */
export function createRejectionProbe(readConnection) {
  return function rejectionFor(req) {
    let service
    try {
      service = readConnection()
    } catch {
      return undefined
    }
    if (service === undefined || service === null) return undefined

    // 0.3.0-rc.1+：admit(request) → PeerAdmission
    if (typeof service.admit === 'function') return admitStatus(service, req)

    // ≤0.2.x：requestRejection(req) → 401 | 403 | undefined
    if (typeof service.requestRejection === 'function') {
      try {
        return service.requestRejection(req)
      } catch {
        return undefined
      }
    }
    return undefined
  }
}

/**
 * 绝对地址：Host 头 + 原始请求目标。构造不出来就退回 `undefined`（`admit` 只把它
 * 当事实数据，不参与 Host 栅栏 —— 栅栏看的是 headers 里的 Host）。
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {string | undefined}
 */
function absoluteUrl(req) {
  const host = typeof req.headers?.host === 'string' && req.headers.host.length > 0
    ? req.headers.host
    : '127.0.0.1'
  try {
    return new URL(req.url ?? '/', `http://${host}`).href
  } catch {
    return undefined
  }
}

/**
 * @param {ConnectionLike & { admit: NonNullable<ConnectionLike['admit']> }} service
 * @param {import('node:http').IncomingMessage} req
 * @returns {number | undefined}
 */
function admitStatus(service, req) {
  let admission
  try {
    admission = service.admit({
      headers: req.headers,
      method: req.method,
      url: absoluteUrl(req),
      socket: req.socket,
    })
  } catch {
    return undefined
  }
  if (typeof admission?.rejection === 'number') return admission.rejection

  const peer = admission?.peer
  if (peer !== undefined && peer !== null && typeof peer.dispose === 'function') {
    // 放行也不能漏：一次请求一个 Peer，用完即弃（异步清理，失败只影响诊断）。
    try {
      Promise.resolve(peer.dispose()).catch(() => {})
    } catch {
      // dispose 同步抛错也只影响这一次请求，本地判据照旧兜底
    }
  }
  return undefined
}
