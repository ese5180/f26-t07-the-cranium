/**
 * Simulated boards (docs/board-simulator.md, "Phase 3"): boards whose firmware runs in a browser tab, on the
 * console's Simulate page. To AWS IoT and to the console each is a board: a thing named cranium-sim-<8 hex>,
 * with the attribute simulated=true and no board attribute, so an nRF7002 DK's. It differs from a board in that it has no
 * certificate (its tab connects with short-lived credentials for it alone), is not in the project's thing
 * group, and lives for SIMULATED_TTL_HOURS unless it is deleted sooner.
 *
 * These are their rules, in one place, so that the fleet's own modules each need one call: the devices list
 * takes them in beside the group's boards, so that a command, a deployment or a promotion picked by hand
 * reaches one as it reaches a board, and what counts the fleet (its numbers, the weekly report, the issues,
 * a rollout's and Update everything's boards) leaves them out.
 */

export const SIMULATED_THING = /^cranium-sim-[0-9a-f]{8}$/;
export const SIMULATED_PER_PERSON = 3;
export const SIMULATED_TTL_HOURS = 72;
export const SIMULATED_BOARD = 'nrf7002dk';
const HOUR_MS = 60 * 60_000;
// The owner, as an attribute: the first 16 hex digits of the SHA-256 of their sub, never the sub or an e-mail.
const OWNER = /^[0-9a-f]{16}$/;
// An instant to the second, as AWS IoT takes in an attribute's value.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export function isSimulatedThing(thing) {
  return typeof thing === 'string' && SIMULATED_THING.test(thing);
}

/** The thing for a new simulated board, from 4 random bytes. */
export function simulatedThingName(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 4) throw new TypeError('4 random bytes');
  return `cranium-sim-${Buffer.from(bytes).toString('hex')}`;
}

/** What its thing carries: what AWS IoT keeps, and nothing that names a person. */
export function simulatedAttributes({ owner, nowMs }) {
  if (!OWNER.test(owner)) throw new TypeError('owner is 16 hex digits');
  // At most three: AWS IoT keeps no more on a thing with no thing type (CreateThing). With no board
  // attribute it is an nRF7002 DK's, as every thing without one is (docs/fleet.md).
  return {
    simulated: 'true',
    owner,
    expires: new Date(nowMs + SIMULATED_TTL_HOURS * HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
}

/**
 * A thing as ListThings gives it ({ thing, attributes }), read as a simulated board, or null for anything
 * else: another name, or not marked simulated.
 */
export function readSimulated(item) {
  const attributes = item?.attributes ?? {};
  if (!isSimulatedThing(item?.thing) || attributes.simulated !== 'true') return null;
  return {
    thing: item.thing,
    board: SIMULATED_BOARD,
    owner: OWNER.test(attributes.owner ?? '') ? attributes.owner : null,
    expiresAt: INSTANT.test(attributes.expires ?? '') ? attributes.expires : null,
  };
}

/** Past its time-to-live, or with none it can be read: it may be deleted. */
export function isExpired(board, nowMs) {
  return board.expiresAt === null || Date.parse(board.expiresAt) <= nowMs;
}

/** The things that count the fleet: a list of things, or of what thingOf() names a thing, without the simulated. */
export function withoutSimulated(items, thingOf = (item) => item) {
  return items.filter((item) => !isSimulatedThing(thingOf(item)));
}
