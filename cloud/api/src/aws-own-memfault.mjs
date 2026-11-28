/**
 * The AWS side of our own copy of what the boards send Memfault (lib/own-memfault.mjs), for the forwarder's
 * function (memfault.mjs): what a board's message has so far and what it makes, in the events table, and the
 * builds' symbols, from the firmware bucket. Reads EVENTS_TABLE, FIRMWARE_BUCKET and AWS_REGION; without the
 * first two there is no copy. Apart from aws-memfault.mjs, so that the forwarding itself needs none of this.
 */

import { DeleteItemCommand, DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const CALL_TIMEOUT_MS = 3000;

function clientSettings(region) {
  return {
    region,
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 1000,
      socketTimeout: CALL_TIMEOUT_MS,
      requestTimeout: CALL_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  };
}

const nameOf = (cause) => String(cause?.name ?? cause?.Code ?? 'Error');
const statusOf = (cause) => cause?.$metadata?.httpStatusCode;

function failure(operation, cause) {
  const error = new Error(`${operation}: ${nameOf(cause)}: ${String(cause?.message ?? cause).slice(0, 300)}`);
  error.code = 'failed';
  return error;
}

function required(env, name) {
  const value = env?.[name];
  if (typeof value !== 'string' || value === '') throw new Error(`Environment variable ${name} is missing`);
  return value;
}

function attribute(value) {
  if (typeof value === 'string') return { S: value };
  if (typeof value === 'boolean') return { BOOL: value };
  if (typeof value === 'number' && Number.isFinite(value)) return { N: String(value) };
  if (Array.isArray(value)) return { L: value.map(attribute) };
  if (value !== null && typeof value === 'object') {
    return {
      M: Object.fromEntries(
        Object.entries(value)
          .filter(([, one]) => one !== undefined)
          .map(([k, one]) => [k, attribute(one)])
      ),
    };
  }
  throw new TypeError(`A value of type ${typeof value} cannot be stored`);
}

/**
 * The store of our own copy, or null when the stack gives this function no events table and firmware bucket
 * (EVENTS_TABLE, FIRMWARE_BUCKET): then the forwarder forwards as before and keeps nothing.
 */
export function createOwnCopyStore(env) {
  const table = env?.EVENTS_TABLE;
  const bucket = env?.FIRMWARE_BUCKET;
  if (typeof table !== 'string' || table === '' || typeof bucket !== 'string' || bucket === '') return null;
  const region = required(env, 'AWS_REGION');
  const dynamo = new DynamoDBClient(clientSettings(region));
  const s3 = new S3Client(clientSettings(region));
  const key = (thing) => ({ pk: { S: thing }, sk: { S: 'MF#pending' } });
  return Object.freeze({
    async readPending(thing) {
      try {
        const out = await dynamo.send(new GetItemCommand({ TableName: table, Key: key(thing), ConsistentRead: true }));
        const total = Number(out?.Item?.total?.N);
        const data = out?.Item?.data?.S;
        if (!Number.isInteger(total) || typeof data !== 'string') return null;
        return { total, data: Buffer.from(data, 'base64') };
      } catch (cause) {
        throw failure('GetItem', cause);
      }
    },
    async writePending(thing, pending, ttl) {
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: table,
            Item: {
              ...key(thing),
              total: { N: String(pending.total) },
              data: { S: pending.data.toString('base64') },
              ttl: { N: String(ttl) },
            },
          })
        );
      } catch (cause) {
        throw failure('PutItem', cause);
      }
    },
    async clearPending(thing) {
      try {
        await dynamo.send(new DeleteItemCommand({ TableName: table, Key: key(thing) }));
      } catch (cause) {
        throw failure('DeleteItem', cause);
      }
    },
    async putEvent(item) {
      try {
        const Item = Object.fromEntries(
          Object.entries(item)
            .filter(([, value]) => value !== undefined)
            .map(([name, value]) => [name, attribute(value)])
        );
        await dynamo.send(new PutItemCommand({ TableName: table, Item }));
      } catch (cause) {
        throw failure('PutItem', cause);
      }
    },
    async readSymbols(version) {
      try {
        const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `symbols/${version}.json` }));
        return JSON.parse(await out.Body.transformToString());
      } catch (cause) {
        if (nameOf(cause) === 'NoSuchKey' || statusOf(cause) === 404) return null;
        throw failure('GetObject', cause);
      }
    },
  });
}
