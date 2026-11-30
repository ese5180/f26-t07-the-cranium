import { createHash } from 'node:crypto';

/**
 * Customers: the console's Customers page (docs/customer-site.md). Release managers only, for
 * reading as for changing: a customer's e-mail address and boards are not for viewers. Every
 * change goes on record in the activity log, as every write does (app.mjs).
 *
 *   GET  /api/customers                               -> { configured, siteUrl, customers: [Customer] }
 *   POST /api/customers { email, name? }              -> 201 { customer }       customer.create
 *        Cognito makes the account in the customer pool and e-mails the invitation, with a
 *        temporary password that nobody here sees
 *   POST /api/customers/{id}/resend                   -> { customer }           customer.resend
 *   POST /api/customers/{id}/boards { thing, label? } -> { customer }           customer.assign
 *   POST /api/customers/{id}/boards/{thing}/claim     -> { code, expiresAt }    customer.claim_issue
 *   POST /api/customers/{id}/boards/{thing}/remove    -> { customer }           customer.unassign
 *   POST /api/customers/{id}/disable                  -> { customer }           customer.disable
 *   POST /api/customers/{id}/enable                   -> { customer }           customer.enable
 *   POST /api/customers/{id}/reset-password           -> { customer }           customer.reset_password
 *        Cognito's admin reset: the old password stops working and Cognito e-mails a code to choose a
 *        new one with. Nothing here sees or sets a password
 *   POST /api/customers/{id}/remove                   -> { customer }           customer.remove
 *        the account is signed out and deleted; boards still assigned to it stay listed under it, as
 *        gone, so that they can be taken back
 *
 * Customer: { id, email, name, status, enabled, confirmed, mfa, createdAt, boards: [{ thing, label, customerLabel, assignedAt }] }, with
 * status invited (has not signed in yet), active, disabled or gone (boards are still assigned to
 * an account that is no longer in the pool, so that they can be taken back). enabled and confirmed are
 * Cognito's, and mfa whether the customer set up an authenticator app (null where it was not asked).
 * A board's `label` is the name the admin gave it; `customerLabel` the customer's own on the customer
 * site ('' for none), which never changes the board's thing name.
 *
 * A board has one owner at most. Assigning it gives it a new id for its owner (customer/boards.mjs),
 * so a link that an earlier owner kept leads nowhere.
 */

import { badRequest, conflict, field, notFound } from '../http.mjs';
import { change } from '../lib/audit.mjs';
import { pairingNameFromShadow } from '../lib/shadow.mjs';
import { LABEL_LIMIT, REF } from '../customer/boards.mjs';
import { requireText, requireThing } from '../lib/validate.mjs';

// A Cognito sub.
const CUSTOMER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Enough to refuse what is plainly not an address; Cognito decides the rest.
const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/;
const NAME_LIMIT = 60;

/**
 * A name the customer set themselves in Cognito, as the console may show it: no control or formatting characters
 * (the bidi overrides among them), spaces folded, and at most NAME_LIMIT characters. It is the customer's word
 * for themselves, so the console labels it as such and never lets it stand for a staff name.
 */
export function clampedName(value) {
  if (typeof value !== 'string') return '';
  return [
    ...value
      .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  ]
    .slice(0, NAME_LIMIT)
    .join('')
    .trim();
}
// How many customers the list asks about their authenticator, AT_ONCE at a time.
const MFA_LISTED = 200;
const AT_ONCE = 8;

const STATUS = Object.freeze({ FORCE_CHANGE_PASSWORD: 'invited', CONFIRMED: 'active', RESET_REQUIRED: 'reset' });

function requireCustomerId(value) {
  if (typeof value !== 'string' || !CUSTOMER_ID.test(value)) {
    throw badRequest('invalid_customer', 'That is not the id of a customer.');
  }
  return value;
}

function requireEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL.test(email) || /[\p{C}]/u.test(email)) {
    throw badRequest('invalid_email', "Give the customer's e-mail address, such as name@example.com.");
  }
  return email;
}

function statusOf(customer) {
  if (customer === null) return 'gone';
  if (!customer.enabled) return 'disabled';
  return STATUS[customer.status] ?? 'other';
}

function view(customer, boards, id = customer?.sub) {
  return {
    id,
    email: customer?.email ?? '',
    name: clampedName(customer?.name),
    status: statusOf(customer),
    enabled: customer?.enabled === true,
    confirmed: customer?.status === 'CONFIRMED',
    mfa: typeof customer?.mfa === 'boolean' ? customer.mfa : null,
    createdAt: Number.isFinite(customer?.createdAt) ? new Date(customer.createdAt).toISOString() : null,
    boards: boards
      .filter((item) => item.owner === id)
      .map(({ thing, label, customerLabel, assignedAt }) => ({
        thing,
        label,
        customerLabel: customerLabel ?? '',
        assignedAt,
      }))
      .sort((a, b) => (a.thing < b.thing ? -1 : 1)),
  };
}

export function createCustomerHandlers({ aws, config, now, randomHex, directory }, { devices }) {
  const settings = config.customers ?? null;
  const iso = () => new Date(now()).toISOString();
  const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

  function requireSetUp() {
    if (settings === null) {
      throw conflict('customers_not_set_up', 'This deployment has no customer site, so it has no customers either.');
    }
  }

  /** The customer, as Cognito has them now, or 404. */
  async function existing(id, entry) {
    const customer = await aws.getCustomer(id);
    if (customer === null) throw notFound('unknown_customer', 'There is no customer with this id.');
    entry.detail.email = customer.email;
    return customer;
  }

  async function current(customer) {
    return view(customer, await aws.listOwnership());
  }

  /** A fresh id for a board's assignment: 16 hex digits from the CSPRNG. */
  function newRef() {
    const ref = String(randomHex(8)).slice(0, 16);
    if (!REF.test(ref)) throw new Error('randomHex did not give 16 hex digits');
    return ref;
  }

  /** Switch a customer's account off, or on again. */
  async function switchTo(enabled, params, entry) {
    requireSetUp();
    const id = requireCustomerId(params.id);
    entry.target = id;
    const customer = await existing(id, entry);
    const result = await aws.setCustomerEnabled(id, enabled);
    if (!result.ok) throw notFound('unknown_customer', 'There is no customer with this id.');
    change(entry, 'account', customer.enabled === false ? 'disabled' : 'enabled', enabled ? 'enabled' : 'disabled');
    return { body: { customer: await current({ ...customer, enabled }) } };
  }

  /** Each customer with whether an authenticator is set up, which ListUsers does not say. */
  async function withAuthenticators(customers) {
    const out = [...customers];
    for (let start = 0; start < Math.min(out.length, MFA_LISTED); start += AT_ONCE) {
      const part = out.slice(start, Math.min(start + AT_ONCE, MFA_LISTED));
      const full = await Promise.all(part.map((customer) => aws.getCustomer(customer.sub).catch(() => null)));
      full.forEach((found, index) => {
        if (found !== null) out[start + index] = { ...out[start + index], mfa: found.mfa };
      });
    }
    return out;
  }

  return {
    async list({ caller }) {
      // A read, and still for release managers only, asked of Cognito now.
      await directory.requireLiveWriter(caller);
      if (settings === null) return { body: { configured: false, siteUrl: '', customers: [] } };
      const [listed, ownership] = await Promise.all([aws.listCustomers(), aws.listOwnership()]);
      const customers = await withAuthenticators(listed);
      const known = new Set(customers.map((customer) => customer.sub));
      const gone = [...new Set(ownership.map((item) => item.owner).filter((owner) => !known.has(owner)))];
      return {
        body: {
          configured: true,
          siteUrl: settings.siteUrl,
          customers: [
            ...customers.map((customer) => view(customer, ownership)),
            ...gone.map((owner) => view(null, ownership, owner)),
          ].sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : a.id < b.id ? -1 : 1)),
        },
      };
    },

    async create({ entry, json }) {
      requireSetUp();
      const body = json();
      const email = requireEmail(field(body, 'email'));
      entry.detail.email = email;
      const name = requireText(field(body, 'name'), 'name', { max: NAME_LIMIT });
      if (settings.siteUrl === '') {
        throw conflict(
          'customer_site_has_no_address',
          'The customer site has no address yet, so an invitation ' +
            'would lead nowhere. Set CustomerDomainName first (docs/customer-site.md).'
        );
      }
      const result = await aws.inviteCustomer({ email, name });
      if (!result.ok) throw conflict('customer_exists', 'There is a customer with this e-mail address already.');
      entry.target = result.customer.sub;
      change(entry, 'email', null, email);
      change(entry, 'name', null, name);
      change(entry, 'account', null, 'invited');
      return { status: 201, body: { customer: view(result.customer, []) } };
    },

    async resend({ params, entry }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      entry.target = id;
      const customer = await existing(id, entry);
      if (customer.status !== 'FORCE_CHANGE_PASSWORD') {
        throw conflict(
          'customer_not_invited',
          'This customer has signed in already: there is no invitation to send again.'
        );
      }
      if (settings.siteUrl === '') {
        throw conflict('customer_site_has_no_address', 'The customer site has no address yet.');
      }
      const result = await aws.resendInvitation(customer.email);
      if (!result.ok && result.reason === 'not_found')
        throw notFound('unknown_customer', 'There is no customer with this id.');
      if (!result.ok) throw conflict('customer_not_invited', 'This customer has signed in already.');
      return { body: { customer: await current(customer) } };
    },

    async assign({ params, actor, entry, json }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      entry.detail.customer = id;
      const body = json();
      const thing = requireThing(field(body, 'thing'));
      entry.target = thing;
      const label = requireText(field(body, 'label'), 'label', { max: LABEL_LIMIT });
      if (label) entry.detail.label = label;
      const customer = await existing(id, entry);
      if (!(await devices.groupThings()).includes(thing)) {
        throw notFound('unknown_device', 'No board with that name is registered.');
      }
      const owner = (await aws.listOwnership()).find((item) => item.thing === thing)?.owner;
      if (owner === id) throw conflict('already_assigned', "This board is this customer's already.");
      if (owner !== undefined) {
        throw conflict('board_taken', 'This board belongs to another customer. Take it back from them first.');
      }
      const result = await aws.assignBoard({ thing, owner: id, ref: newRef(), label, at: iso(), by: actor.sub });
      if (!result.ok) throw conflict('board_taken', 'This board was given to another customer a moment ago.');
      change(entry, 'owner', null, customer.email || id);
      change(entry, 'label', null, label);
      return { body: { customer: await current(customer) } };
    },

    async assignSelf({ actor, entry, json }) {
      requireSetUp();
      const boardId = field(json(), 'boardId');
      if (typeof boardId !== 'string' || !/^[0-9a-f]{16}$/.test(boardId)) {
        throw badRequest('invalid_board_id', 'The printed board label is not valid.');
      }
      const thing = `cranium-${boardId}`;
      entry.target = thing;
      entry.detail.email = actor.email;
      if (!(await devices.groupThings()).includes(thing)) {
        throw notFound('unknown_device', 'No board with that label is registered.');
      }
      const shadow = await aws.getShadow(thing);
      if (pairingNameFromShadow(shadow, now()) === null) {
        throw conflict(
          'pairing_window_closed',
          'Hold Button 1 on the board for 5 seconds to open Bluetooth, then scan its QR code again.'
        );
      }
      const owner = (await aws.listOwnership()).find((item) => item.thing === thing)?.owner;
      if (owner === actor.sub) return { body: { board: { id: boardId, claimed: false } } };
      if (owner !== undefined) throw notFound('unknown_device', 'This board is not available for this account.');
      const result = await aws.assignBoard({
        thing,
        owner: actor.sub,
        ref: newRef(),
        label: '',
        at: iso(),
        by: actor.sub,
      });
      if (!result.ok) throw notFound('unknown_device', 'This board is not available for this account.');
      change(entry, 'owner', null, actor.email || actor.sub);
      change(entry, 'proof', null, 'button_pairing_window');
      return { body: { board: { id: boardId, claimed: true } } };
    },

    async issueClaim({ params, actor, entry, json }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      const thing = requireThing(params.thing);
      entry.detail.customer = id;
      entry.target = thing;
      const body = json();
      const label = requireText(field(body, 'label'), 'label', { max: LABEL_LIMIT });
      const customer = await existing(id, entry);
      if (!(await devices.groupThings()).includes(thing))
        throw notFound('unknown_device', 'No board with that name is registered.');
      if ((await aws.listOwnership()).some((item) => item.thing === thing && item.owner)) {
        throw conflict('board_taken', 'This board already belongs to a customer. Take it back first.');
      }
      const code = String(randomHex(32)).slice(0, 64).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('randomHex did not give a 256-bit claim code');
      const codeHash = createHash('sha256').update(code).digest('hex');
      const createdAt = now();
      const expiresAt = new Date(createdAt + CLAIM_TTL_MS).toISOString();
      const result = await aws.createBoardClaim({
        codeHash,
        thing,
        owner: id,
        label,
        at: new Date(createdAt).toISOString(),
        expiresAt: Math.floor((createdAt + CLAIM_TTL_MS) / 1000),
        by: actor.sub,
      });
      if (!result.ok) throw conflict('claim_exists', 'A claim is already prepared for this board.');
      change(entry, 'claim', null, 'issued');
      entry.detail.expiresAt = expiresAt;
      return { body: { customer: await current(customer), claim: { code, expiresAt } } };
    },

    async unassign({ params, entry }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      entry.detail.customer = id;
      const thing = requireThing(params.thing);
      entry.target = thing;
      // An account that is gone from the pool can still have its boards taken back.
      const customer = await aws.getCustomer(id);
      if (customer !== null) entry.detail.email = customer.email;
      const result = await aws.unassignBoard({ thing, owner: id, at: iso() });
      if (!result.ok) throw notFound('not_assigned', "This board is not this customer's.");
      change(entry, 'owner', customer?.email || id, null);
      return { body: { customer: view(customer, await aws.listOwnership(), id) } };
    },

    async disable({ params, entry }) {
      return switchTo(false, params, entry);
    },

    async enable({ params, entry }) {
      return switchTo(true, params, entry);
    },

    async resetPassword({ params, entry }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      entry.target = id;
      const customer = await existing(id, entry);
      if (customer.status === 'FORCE_CHANGE_PASSWORD') {
        throw conflict(
          'customer_not_signed_in',
          'This customer has not chosen a password yet: send the invitation again instead.'
        );
      }
      if (!customer.enabled) {
        throw conflict('customer_disabled', 'This customer is switched off. Switch them on first.');
      }
      const result = await aws.resetCustomerPassword(id);
      if (!result.ok && result.reason === 'not_found') {
        throw notFound('unknown_customer', 'There is no customer with this id.');
      }
      if (!result.ok) {
        throw conflict('customer_not_signed_in', 'Cognito cannot reset the password of this account now.');
      }
      change(entry, 'account', statusOf(customer), 'reset');
      return { body: { customer: await current({ ...customer, status: 'RESET_REQUIRED' }) } };
    },

    async remove({ params, entry }) {
      requireSetUp();
      const id = requireCustomerId(params.id);
      entry.target = id;
      const customer = await existing(id, entry);
      const result = await aws.deleteCustomer(id);
      if (!result.ok) throw notFound('unknown_customer', 'There is no customer with this id.');
      change(entry, 'account', statusOf(customer), null);
      return { body: { customer: view(null, await aws.listOwnership(), id) } };
    },
  };
}
