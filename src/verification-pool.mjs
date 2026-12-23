// One scheduling budget per SDK module. A slot belongs to one provider at a
// time so channels, release guards and asset generations never mix runtimes.
export class VerificationPool {
  #slots = new Set()
  #queue = []
  #limit

  constructor(concurrency = globalThis.navigator?.hardwareConcurrency) {
    this.#limit = Math.min(4, Math.max(1, Math.floor((concurrency || 4) / 2)))
  }

  submit(owner, run, signal) {
    if (signal?.aborted) return Promise.reject(aborted())
    if (this.#queue.length >= 64) {
      return Promise.reject(new Error('local verifier queue is full'))
    }
    return new Promise((resolve, reject) => {
      const job = { owner, run, resolve, reject, signal }
      job.cancel = () => {
        const index = this.#queue.indexOf(job)
        if (index >= 0) this.#queue.splice(index, 1)
        // An already dispatched synchronous WASM call still owns its slot.
        reject(aborted())
      }
      signal?.addEventListener('abort', job.cancel, { once: true })
      this.#queue.push(job)
      this.#drain()
    })
  }

  #drain() {
    while (this.#queue.length) {
      const { owner } = this.#queue[0]
      const idle = [...this.#slots].filter(slot => !slot.active)
      let slot = idle.find(candidate => candidate.owner === owner)
      if (!slot) {
        if (this.#slots.size >= this.#limit) {
          if (!idle.length) return
          this.#discard(idle[0])
        }
        slot = { owner, worker: null, promise: null, backend: 'all', timeoutMs: 120_000 }
        this.#slots.add(slot)
      }
      clearTimeout(slot.idleTimer)
      slot.active = this.#queue.shift()
      void this.#dispatch(slot, slot.active)
    }
  }

  async #dispatch(slot, job) {
    try {
      job.resolve(await job.run(slot))
    } catch (error) {
      job.reject(error)
    } finally {
      job.signal?.removeEventListener('abort', job.cancel)
      slot.active = null
      if (this.#slots.has(slot)) {
        if (!slot.worker) this.#discard(slot)
        else slot.idleTimer = setTimeout(() => {
          if (this.#slots.size > 1) this.#discard(slot)
        }, 30_000)
      }
      this.#drain()
    }
  }

  #discard(slot) {
    this.#slots.delete(slot)
    clearTimeout(slot.idleTimer)
    slot.owner.retire(slot)
  }

  release(owner) {
    const error = new Error('local verifier provider was released')
    this.#queue = this.#queue.filter(job => {
      if (job.owner !== owner) return true
      job.signal?.removeEventListener('abort', job.cancel)
      job.reject(error)
      return false
    })
    for (const slot of this.#slots) {
      if (slot.owner !== owner) continue
      slot.active?.reject(error)
      this.#discard(slot)
    }
    this.#drain()
  }
}

function aborted() {
  return new DOMException('operation aborted', 'AbortError')
}
