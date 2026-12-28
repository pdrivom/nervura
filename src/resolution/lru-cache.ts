/**
 * Simple LRU cache backed by JavaScript's insertion-ordered Map.
 *
 * Used by ReferenceResolver to bound the per-resolver caches that
 * previously grew without limit and OOM'd on large codebases (20k+
 * files). Each cache is sized independently — see `index.ts` for
 * the chosen limits per cache type.
 *
 * Eviction is plain LRU: on `set`, if the cache is full, the
 * least-recently-used entry is evicted. Touching via `get` moves the
 * entry to the most-recently-used position so hot keys survive eviction
 * passes.
 *
 * With a weight budget, `max` is instead how many entries are always kept:
 * more stay for as long as everything held fits the budget. A pass over more
 * files than a plain count holds, repeated, misses on every one of them.
 *
 * Recency is a doubly linked list threaded through the entries, oldest
 * first. Moving an entry is a few pointer writes: doing it by deleting and
 * re-inserting the Map key made a cache hit the single hottest line of
 * resolution, and left the Map's table to rehash as the deleted slots piled up.
 */
interface LRUEntry<K, V> {
  key: K;
  value: V;
  weight: number;
  older: LRUEntry<K, V> | null;
  newer: LRUEntry<K, V> | null;
}

/** What a cache may hold past its count, and what one value takes of it. */
export interface WeightBudget<V> {
  budget: number;
  of: (value: V) => number;
}

export class LRUCache<K, V> {
  private readonly max: number;
  private readonly store = new Map<K, LRUEntry<K, V>>();
  private oldest: LRUEntry<K, V> | null = null;
  private newest: LRUEntry<K, V> | null = null;
  private weight = 0;

  constructor(max: number, private readonly weigh?: WeightBudget<V>) {
    if (!Number.isFinite(max) || max <= 0) {
      throw new Error(`LRUCache max must be a positive finite number, got ${max}`);
    }
    this.max = Math.floor(max);
  }

  get size(): number {
    return this.store.size;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) return undefined;
    this.touch(entry);
    return entry.value;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  set(key: K, value: V): void {
    const weight = this.weigh === undefined ? 0 : this.weigh.of(value);
    const entry = this.store.get(key);
    if (entry !== undefined) {
      this.weight += weight - entry.weight;
      entry.value = value;
      entry.weight = weight;
      this.touch(entry);
    } else {
      const added: LRUEntry<K, V> = { key, value, weight, older: this.newest, newer: null };
      if (this.newest !== null) this.newest.newer = added;
      else this.oldest = added;
      this.newest = added;
      this.store.set(key, added);
      this.weight += weight;
    }
    while (this.store.size > this.max && (this.weigh === undefined || this.weight > this.weigh.budget)) {
      const dropped = this.oldest!;
      this.store.delete(dropped.key);
      this.unlink(dropped);
      this.weight -= dropped.weight;
    }
  }

  clear(): void {
    this.store.clear();
    this.oldest = null;
    this.newest = null;
    this.weight = 0;
  }

  /** Make an entry the most recently used. */
  private touch(entry: LRUEntry<K, V>): void {
    if (entry === this.newest) return;
    this.unlink(entry);
    entry.older = this.newest;
    entry.newer = null;
    this.newest!.newer = entry;
    this.newest = entry;
  }

  private unlink(entry: LRUEntry<K, V>): void {
    if (entry.older !== null) entry.older.newer = entry.newer;
    else this.oldest = entry.newer;
    if (entry.newer !== null) entry.newer.older = entry.older;
    else this.newest = entry.older;
  }
}
