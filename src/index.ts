import { report } from './helper';

const pkgName = 'hydreigon';

export type Node<TKey extends PropertyKey = PropertyKey> = {
  index: TKey;
  branch?: (TKey | Node<TKey>)[];
};

/** The properties of an item. For a union, those of every member. */
export type KeyOf<TItem> = TItem extends unknown ? keyof TItem : never;

/** The `[property, value]` pairs an item can be searched by. */
export type ConditionOf<TItem> = TItem extends unknown
  ? { [TKey in keyof TItem]-?: [TKey, TItem[TKey]] }[keyof TItem]
  : never;

/** An index to create: a property, or a property with indexes inside it. */
export type Head<TItem> = KeyOf<TItem> | Node<KeyOf<TItem>>;

type Filed = { [key in PropertyKey]: any };

export type Branch<TItem extends { [key in PropertyKey]: any } = any> = Map<
  PropertyKey,
  Map<PropertyKey, Set<TItem> | Hydreigon<TItem, any>>
>;

export class Hydreigon<
  TItem extends { [key in PropertyKey]: any } = any,
  TCondition extends [PropertyKey, any] = ConditionOf<TItem>,
> {
  protected _items = new Set<TItem>();
  protected _branch: Branch<TItem> = new Map();
  protected _branchMap?: Map<PropertyKey, Head<TItem>[]>;
  protected _compareFn?: (a: TItem, b: TItem) => number;
  // The values each item was filed under. An item can be mutated after it was
  // added, so its current values may not lead to its old buckets. Only the
  // outermost indexer fills this; the ones inside are handed the values.
  protected _filed = new Map<TItem, Filed>();
  protected _keys?: PropertyKey[];
  // The sets that got items since they were last sorted, shared with the
  // indexers inside. Each is sorted when it is read, so that a change only
  // costs the slices that are looked at.
  protected _unsorted = new Set<Set<TItem>>();

  constructor(...heads: Head<TItem>[]) {
    heads.forEach((head) => {
      const index = typeof head === 'object' ? head.index : head;
      const branch = typeof head === 'object' ? head.branch : undefined;

      if (process.env.NODE_ENV === 'development' && this._branch.has(index)) {
        console.warn(
          '[Hydreigon] Duplicate index of head. The previous one will be overwritten.',
        );
      }

      if (branch) {
        if (!this._branchMap) this._branchMap = new Map();
        this._branchMap.set(index, branch);
      } else if (this._branchMap?.delete(index) && this._branchMap.size === 0) {
        // Overwriting with a branch-less head: drop any stale branch mapping
        // so _branch and _branchMap stay consistent for this index, and keep
        // _branchMap undefined when no branch heads remain.
        this._branchMap = undefined;
      }
      this._branch.set(index, new Map());
    });
  }

  items(returnArray: true): TItem[];
  items(returnArray?: false): Set<TItem>;
  items(returnArray = false) {
    const items = this.sorted(this._items);
    return returnArray ? [...items] : new Set(items);
  }

  get size() {
    return this._items.size;
  }

  add(...items: TItem[]) {
    items.forEach((item) => {
      this.internalAdd(item);
    });
  }

  // The properties of all heads, at any depth.
  protected keys() {
    if (!this._keys) {
      const keys = new Set<PropertyKey>(this._branch.keys());
      const collect = (heads: Head<TItem>[]) => {
        heads.forEach((head) => {
          if (typeof head === 'object') {
            keys.add(head.index);
            if (head.branch) collect(head.branch);
          } else {
            keys.add(head);
          }
        });
      };
      this._branchMap?.forEach(collect);
      this._keys = [...keys];
    }
    return this._keys;
  }

  protected put(items: Set<TItem>, item: TItem) {
    items.add(item);
    if (this._compareFn && items.size > 1) this._unsorted.add(items);
  }

  protected sorted(items: Set<TItem>) {
    if (this._unsorted.has(items)) {
      const arr = [...items].sort(this._compareFn);
      items.clear();
      arr.forEach((item) => {
        items.add(item);
      });
      this._unsorted.delete(items);
    }
    return items;
  }

  protected internalAdd(item: TItem, filed?: Filed) {
    if (this._items.has(item)) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('[Hydreigon] The added item already exists.');
      }
      return;
    }

    this.put(this._items, item);
    if (!filed) {
      filed = {} as Filed;
      for (const key of this.keys()) filed[key] = item[key];
      this._filed.set(item, filed);
    }
    const values = filed;

    this._branch.forEach((map, index) => {
      const value = values[index];
      const items = map.get(value);
      if (!items) {
        const heads = this._branchMap?.get(index);
        if (heads) {
          const indexer = new Hydreigon<TItem, any>(...heads);
          indexer._compareFn = this._compareFn;
          indexer._unsorted = this._unsorted;
          indexer.internalAdd(item, values);
          map.set(value, indexer);
        } else {
          map.set(value, new Set([item]));
        }
      } else if (items instanceof Set) {
        this.put(items, item);
      } else {
        items.internalAdd(item, values);
      }
    });
  }

  delete(...items: TItem[]) {
    items.forEach((item) => {
      this.internalDelete(item);
    });
  }

  protected internalDelete(item: TItem, filed = this._filed.get(item)) {
    if (!this._items.has(item)) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('[Hydreigon] The removed item does not exist.');
      }
      return;
    }

    this._items.delete(item);
    this._filed.delete(item);

    this._branch.forEach((map, index) => {
      const value = filed?.[index];
      const items = map.get(value);
      /* v8 ignore next */
      if (!items) throw report(pkgName);
      if (items instanceof Set) items.delete(item);
      else items.internalDelete(item, filed);
      if (items.size === 0) {
        map.delete(value);
        this._unsorted.delete(items instanceof Set ? items : items._items);
      }
    });
  }

  search(returnArray: true, ...conditions: TCondition[]): TItem[];
  search(returnArray: false, ...conditions: TCondition[]): Set<TItem>;
  search(returnArray: boolean, ...conditions: TCondition[]) {
    const found = this.internalSearch(conditions.concat(), false);
    const items = found && this.sorted(found);
    if (returnArray) {
      return items ? [...items] : [];
    } else {
      return new Set(items);
    }
  }

  protected internalSearch(conditions: TCondition[], size: true): number;
  protected internalSearch(
    conditions: TCondition[],
    size: boolean,
  ): Set<TItem> | undefined;
  protected internalSearch(
    conditions: TCondition[],
    size: boolean,
  ): number | Set<TItem> | undefined {
    const condition = conditions.shift();
    if (!condition)
      throw new Error('[Hydreigon] No search conditions are provided.');
    const [index, value] = condition;

    const map = this._branch.get(index);
    if (!map) {
      throw new Error(
        `[Hydreigon] The searched property "${String(
          index,
        )}" does not exist in the constructor heads parameter.`,
      );
    }

    const indexerOrSet = map.get(value);
    if (conditions.length === 0) {
      if (!indexerOrSet) {
        return size ? 0 : undefined;
      } else if (indexerOrSet instanceof Hydreigon) {
        return size ? indexerOrSet._items.size : indexerOrSet._items;
      } else {
        return size ? indexerOrSet.size : indexerOrSet;
      }
    } else {
      const [nextIndex] = conditions[0];
      const branch = this._branchMap?.get(index);
      if (
        branch &&
        !(indexerOrSet instanceof Set) &&
        branch.some((indexOrNode) => {
          if (typeof indexOrNode === 'object') {
            return indexOrNode.index === nextIndex;
          } else {
            return indexOrNode === nextIndex;
          }
        })
      ) {
        if (!indexerOrSet) {
          return size ? 0 : undefined;
        } else {
          return indexerOrSet.internalSearch(conditions, size);
        }
      } else {
        throw new Error(
          `[Hydreigon] The searched branch "${String(
            nextIndex,
          )}" does not exist in the branch "${String(index)}".`,
        );
      }
    }
  }

  searchSize(...conditions: TCondition[]): number {
    return this.internalSearch(conditions, true);
  }

  searchHas(item: TItem, ...conditions: TCondition[]) {
    const items = this.internalSearch(conditions, false);
    return items ? items.has(item) : false;
  }

  get sort() {
    return this._compareFn;
  }
  set sort(compareFn: ((a: TItem, b: TItem) => number) | undefined) {
    if (this._compareFn === compareFn) return;
    this.sorted(this._items);
    this._compareFn = compareFn;

    this.refresh();
  }

  readd(...items: TItem[]) {
    items.forEach((item) => {
      this.internalDelete(item);
      this.internalAdd(item);
    });
  }

  refresh() {
    const arr = [...this._items];
    if (this._compareFn) arr.sort(this._compareFn);
    this.clear();
    arr.forEach((item) => {
      this.internalAdd(item);
    });
    // Added in order, so there is nothing left to sort.
    this._unsorted.clear();
  }

  clear() {
    this._branch.forEach((map) => {
      map.forEach((indexerOrSet) => {
        if (indexerOrSet instanceof Set) {
          indexerOrSet.clear();
        } else {
          indexerOrSet.dispose();
        }
      });
      map.clear();
    });
    this._items.clear();
    this._filed.clear();
    this._unsorted.clear();
  }

  dispose() {
    this.clear();
    this._branch.clear();
    if (this._branchMap) {
      this._branchMap.clear();
      this._branchMap = undefined;
    }
    this._compareFn = undefined;
  }
}
