import { DatabaseSync } from 'node:sqlite'
import { digest } from '../plant/image.js'
import { requireThat, integer } from '../grid/contract.js'

const origin = '0'.repeat(64)
const schema = 1

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const pairs = Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + canonical(value[key]))
  return '{' + pairs.join(',') + '}'
}

function fingerprint(index, previous, payload) {
  return digest('ridge/v1\n' + index + '\n' + previous + '\n' + payload)
}

function initialize(db) {
  db.exec('PRAGMA busy_timeout=5000')
  db.exec('PRAGMA synchronous=FULL')
  db.exec('BEGIN IMMEDIATE')
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version === 0) {
      db.exec(`
        CREATE TABLE journal (
          position INTEGER PRIMARY KEY,
          token TEXT NOT NULL UNIQUE,
          previous TEXT NOT NULL,
          payload TEXT NOT NULL,
          seal TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE TABLE checkpoint (
          singleton INTEGER PRIMARY KEY CHECK (singleton=1),
          position INTEGER NOT NULL,
          seal TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version=1;
      `)
      db.prepare('INSERT INTO checkpoint VALUES (1,0,?)').run(origin)
    } else {
      requireThat(version === schema, 'SCHEMA', String(version))
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function verify(row, previous, position) {
  requireThat(row.position === position && row.previous === previous,
    'CHAIN_GAP', position)
  const seal = fingerprint(position, previous, row.payload)
  requireThat(seal === row.seal, 'BAD_SEAL', position)
  const data = JSON.parse(row.payload)
  requireThat(row.token === data.command.key, 'BAD_TOKEN', position)
  return data
}

export class Journal {
  #db
  #active = false

  constructor(path) {
    this.#db = new DatabaseSync(path)
    try {
      initialize(this.#db)
    } catch (err) {
      this.#db.close()
      throw err
    }
  }

  #read(limit) {
    const head = this.#db.prepare('SELECT position,seal FROM checkpoint').get()
    requireThat(head, 'NO_CHECKPOINT', 'journal')
    if (limit !== undefined) integer(limit, 0, head.position, 'position')
    const records = []
    let previous = origin
    let position = 0
    const query = this.#db.prepare('SELECT * FROM journal ORDER BY position')
    for (const row of query.iterate()) {
      const event = verify(row, previous, ++position)
      if (limit === undefined || position <= limit) {
        records.push({ position, seal: row.seal, event })
      }
      previous = row.seal
    }
    requireThat(position === head.position && previous === head.seal,
      'BROKEN_HEAD', 'journal')
    return {
      records,
      position: records.length,
      seal: records.at(-1)?.seal ?? origin
    }
  }

  #atomic(write, work) {
    requireThat(!this.#active, 'NESTED', 'journal')
    this.#db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
    this.#active = true
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    } finally {
      this.#active = false
    }
  }

  snapshot(position) {
    return this.#atomic(false, () => this.#read(position))
  }

  transact(command, makeEvent) {
    return this.#atomic(true, () => {
      const current = this.#read()
      const existing = current.records.find(r => r.event.command.key === command.key)
      if (existing) {
        requireThat(canonical(existing.event.command) === canonical(command),
          'KEY_CONFLICT', command.key)
        return existing
      }
      const event = makeEvent(current)
      const position = current.position + 1
      const payload = canonical(event)
      const seal = fingerprint(position, current.seal, payload)
      this.#db.prepare('INSERT INTO journal VALUES (?,?,?,?,?)')
        .run(position, command.key, current.seal, payload, seal)
      const update = this.#db.prepare(
        'UPDATE checkpoint SET position=?, seal=? WHERE position=? AND seal=?'
      ).run(position, seal, current.position, current.seal)
      requireThat(update.changes === 1, 'HEAD_MOVED', command.key)
      return { position, seal, event }
    })
  }

  close() {
    this.#db.close()
  }
}
