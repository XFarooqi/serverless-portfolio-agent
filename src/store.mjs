// One small repository API over a single DynamoDB table (pk, sk, expiresAt), plus an in-memory version with
// the same conditional behaviour for tests and local development.
//
// Items are plain objects: { pk, sk, ...attributes }. Attribute values may be strings, numbers, booleans,
// or arrays of strings. Reads ignore items whose expiresAt (epoch seconds) is in the past, because DynamoDB's
// TTL deletes expired items lazily.

const nowSeconds = () => Math.floor(Date.now() / 1000);
const isLive = (item, now = nowSeconds()) => item && !(Number(item.expiresAt) > 0 && Number(item.expiresAt) <= now);

export function createMemoryStore({ clock = () => Date.now() } = {}) {
  const items = new Map();
  const key = (pk, sk) => `${pk}\u0000${sk}`;
  const now = () => Math.floor(clock() / 1000);
  const copy = (x) => (x ? structuredClone(x) : null);

  return {
    kind: 'memory',
    items,
    async get(pk, sk) {
      const it = items.get(key(pk, sk));
      return isLive(it, now()) ? copy(it) : null;
    },
    async put(item) {
      items.set(key(item.pk, item.sk), copy(item));
    },
    async putIfAbsent(item) {
      const existing = items.get(key(item.pk, item.sk));
      if (isLive(existing, now())) return false;
      items.set(key(item.pk, item.sk), copy(item));
      return true;
    },
    async delete(pk, sk) {
      items.delete(key(pk, sk));
    },
    // Takes one back from a counter (for example when a booking is cancelled); never goes below zero.
    async release(pk, sk) {
      const k = key(pk, sk);
      const it = items.get(k);
      if (!isLive(it, now()) || !(Number(it.v) > 0)) return false;
      items.set(k, { ...it, v: Number(it.v) - 1 });
      return true;
    },
    // Deletes the item and returns it, or null if it didn't exist or had expired. Only one caller can get it.
    async take(pk, sk) {
      const k = key(pk, sk);
      const it = items.get(k);
      items.delete(k);
      return isLive(it, now()) ? copy(it) : null;
    },
    // Sets item[attr] = value only if it is missing or below `below` (a lease). Creates the item if needed.
    async claim(pk, sk, attr, value, below) {
      const k = key(pk, sk);
      const it = items.get(k);
      if (it && it[attr] !== undefined && !(Number(it[attr]) < below)) return false;
      items.set(k, { ...(it || { pk, sk }), [attr]: value });
      return true;
    },
    async increment(pk, sk, { by = 1, max, expiresAt }) {
      const k = key(pk, sk);
      let it = items.get(k);
      if (!isLive(it, now())) it = null;
      const current = it ? Number(it.v) || 0 : 0;
      if (max !== undefined && current + by > max) return false;
      items.set(k, { ...(it || { pk, sk }), v: current + by, ...(expiresAt ? { expiresAt } : {}) });
      return true;
    },
    async add(pk, sk, by, expiresAt) {
      const k = key(pk, sk);
      const it = items.get(k);
      const current = isLive(it, now()) ? Number(it.v) || 0 : 0;
      items.set(k, { ...(it || { pk, sk }), v: current + by, ...(expiresAt ? { expiresAt } : {}) });
    },
    async query(pk, { from, to, limit = 1000 } = {}) {
      const out = [];
      for (const it of items.values()) {
        if (it.pk !== pk || !isLive(it, now())) continue;
        if (from !== undefined && it.sk < from) continue;
        if (to !== undefined && it.sk > to) continue;
        out.push(copy(it));
      }
      out.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0));
      return out.slice(0, limit);
    },
  };
}

// ---- DynamoDB ---------------------------------------------------------------------------------------

function marshal(value) {
  if (typeof value === 'string') return { S: value };
  if (typeof value === 'number') return { N: String(value) };
  if (typeof value === 'boolean') return { BOOL: value };
  if (value === null || value === undefined) return { NULL: true };
  if (Array.isArray(value)) return { L: value.map(marshal) };
  throw new Error(`Unsupported attribute type: ${typeof value}`);
}

function unmarshal(av) {
  if ('S' in av) return av.S;
  if ('N' in av) return Number(av.N);
  if ('BOOL' in av) return av.BOOL;
  if ('NULL' in av) return null;
  if ('L' in av) return av.L.map(unmarshal);
  if ('SS' in av) return [...av.SS];
  if ('M' in av) return Object.fromEntries(Object.entries(av.M).map(([k, v]) => [k, unmarshal(v)]));
  return undefined;
}

const toItem = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, marshal(v)]),
);
const fromItem = (item) => (item ? Object.fromEntries(Object.entries(item).map(([k, v]) => [k, unmarshal(v)])) : null);

export async function createDynamoStore({ tableName, region, client, sdk } = {}) {
  const ddb = sdk || await import('@aws-sdk/client-dynamodb');
  const db = client || new ddb.DynamoDBClient({ region });
  const isConditionFailure = (err) => err?.name === 'ConditionalCheckFailedException';
  const TableName = tableName;

  return {
    kind: 'dynamodb',
    async get(pk, sk) {
      const r = await db.send(new ddb.GetItemCommand({ TableName, Key: toItem({ pk, sk }), ConsistentRead: true }));
      const item = fromItem(r.Item);
      return isLive(item) ? item : null;
    },
    async put(item) {
      await db.send(new ddb.PutItemCommand({ TableName, Item: toItem(item) }));
    },
    async putIfAbsent(item) {
      try {
        await db.send(new ddb.PutItemCommand({
          TableName,
          Item: toItem(item),
          // An expired item that TTL hasn't removed yet doesn't block the slot.
          ConditionExpression: 'attribute_not_exists(pk) OR (attribute_exists(expiresAt) AND expiresAt <= :now)',
          ExpressionAttributeValues: { ':now': { N: String(nowSeconds()) } },
        }));
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },
    async delete(pk, sk) {
      await db.send(new ddb.DeleteItemCommand({ TableName, Key: toItem({ pk, sk }) }));
    },
    async release(pk, sk) {
      try {
        await db.send(new ddb.UpdateItemCommand({
          TableName, Key: toItem({ pk, sk }), UpdateExpression: 'ADD #v :minus',
          ConditionExpression: 'attribute_exists(#v) AND #v > :zero',
          ExpressionAttributeNames: { '#v': 'v' }, ExpressionAttributeValues: { ':minus': { N: '-1' }, ':zero': { N: '0' } },
        }));
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },
    async take(pk, sk) {
      try {
        const r = await db.send(new ddb.DeleteItemCommand({
          TableName, Key: toItem({ pk, sk }), ConditionExpression: 'attribute_exists(pk)', ReturnValues: 'ALL_OLD',
        }));
        const item = fromItem(r.Attributes);
        return isLive(item) ? item : null;
      } catch (err) {
        if (isConditionFailure(err)) return null;
        throw err;
      }
    },
    async claim(pk, sk, attr, value, below) {
      try {
        await db.send(new ddb.UpdateItemCommand({
          TableName, Key: toItem({ pk, sk }), UpdateExpression: 'SET #a = :v',
          ConditionExpression: 'attribute_not_exists(#a) OR #a < :below',
          ExpressionAttributeNames: { '#a': attr },
          ExpressionAttributeValues: { ':v': marshal(value), ':below': marshal(below) },
        }));
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },
    async increment(pk, sk, { by = 1, max, expiresAt }) {
      const values = { ':by': { N: String(by) } };
      let condition;
      if (max !== undefined) {
        values[':limit'] = { N: String(max - by) };
        condition = 'attribute_not_exists(#v) OR #v <= :limit';
      }
      let update = 'ADD #v :by';
      const names = { '#v': 'v' };
      if (expiresAt) {
        update += ' SET #e = :e';
        names['#e'] = 'expiresAt';
        values[':e'] = { N: String(expiresAt) };
      }
      try {
        await db.send(new ddb.UpdateItemCommand({
          TableName,
          Key: toItem({ pk, sk }),
          UpdateExpression: update,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }));
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },
    async add(pk, sk, by, expiresAt) {
      const names = { '#v': 'v' };
      const values = { ':by': { N: String(by) } };
      let update = 'ADD #v :by';
      if (expiresAt) {
        update += ' SET #e = :e';
        names['#e'] = 'expiresAt';
        values[':e'] = { N: String(expiresAt) };
      }
      await db.send(new ddb.UpdateItemCommand({
        TableName, Key: toItem({ pk, sk }), UpdateExpression: update,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values,
      }));
    },
    async query(pk, { from, to, limit = 1000 } = {}) {
      const names = { '#pk': 'pk' };
      const values = { ':pk': { S: pk } };
      let cond = '#pk = :pk';
      if (from !== undefined && to !== undefined) {
        cond += ' AND #sk BETWEEN :from AND :to';
        names['#sk'] = 'sk';
        values[':from'] = { S: from };
        values[':to'] = { S: to };
      } else if (from !== undefined) {
        cond += ' AND #sk >= :from';
        names['#sk'] = 'sk';
        values[':from'] = { S: from };
      }
      const out = [];
      let ExclusiveStartKey;
      do {
        const r = await db.send(new ddb.QueryCommand({
          TableName, KeyConditionExpression: cond, ExpressionAttributeNames: names,
          ExpressionAttributeValues: values, ExclusiveStartKey, Limit: Math.min(limit, 1000),
        }));
        for (const raw of r.Items || []) {
          const it = fromItem(raw);
          if (isLive(it)) out.push(it);
        }
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey && out.length < limit);
      return out.slice(0, limit);
    },
  };
}

export const _internal = { marshal, unmarshal, toItem, fromItem };
