// Tests for what infra/template.yaml promises of simulated boards on AWS IoT (docs/board-simulator.md,
// phase 3.2): the role whose 15-minute credentials, narrowed by a session policy to one thing, let the
// Simulate page's board talk MQTT. It allows a cranium-sim-* thing what the device policy allows a board,
// and nothing on any other thing; only the API's role can assume it, through a policy of its own. Read
// as indented text, as in infra.test.mjs.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
const template = read('infra/template.yaml');
const ARN = 'arn:${AWS::Partition}:iot:${AWS::Region}:${AWS::AccountId}';
const OWN = '${!iot:Connection.Thing.ThingName}';

function block(text, key, indent = 2) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${' '.repeat(indent)}${key}:`));
  assert.notEqual(start, -1, `${key} is missing`);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break;
    end += 1;
  }
  return lines.slice(start, end).join('\n');
}

function statement(text, sid) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- Sid: ${sid}`);
  assert.notEqual(start, -1, `${sid} is missing`);
  const indent = lines[start].length - lines[start].trimStart().length;
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== '' && !line.trim().startsWith('#') && line.length - line.trimStart().length <= indent) break;
    end += 1;
  }
  return lines.slice(start, end).join('\n');
}

/** The resources of a statement: its !Sub ARNs, in order. */
const resources = (text) => [...text.matchAll(/!Sub '([^']+)'/g)].map((m) => m[1]);

/** The device policy's resources for one action, with the board's own name as a simulated board's. */
function deviceResources(action) {
  const policy = block(template, 'DevicePolicy');
  const part = policy.split(`Action: ${action}\n`)[1].split('- Effect:')[0];
  return resources(part).map((arn) => arn.replace(OWN, 'cranium-sim-*'));
}

test("a simulated board's role allows what the device policy allows a board, on cranium-sim-* things only", () => {
  const role = block(template, 'SimBoardRole');
  assert.ok(role.includes('Type: AWS::IAM::Role'));
  const sids = {
    'iot:Connect': 'ConnectAsASimulatedBoard',
    'iot:Publish': 'PublishAsASimulatedBoard',
    'iot:Subscribe': 'SubscribeAsASimulatedBoard',
    'iot:Receive': 'ReceiveAsASimulatedBoard',
  };
  for (const [action, sid] of Object.entries(sids)) {
    const text = statement(role, sid);
    assert.ok(text.includes(`Action: ${action}\n`), sid);
    assert.ok(text.includes('Effect: Allow'), sid);
    assert.deepEqual(resources(text), deviceResources(action), `${sid}: the device policy's, for cranium-sim-*`);
    for (const arn of resources(text)) {
      assert.ok(arn.startsWith(`${ARN}:`), arn);
      assert.ok(arn.includes('cranium-sim-*'), `${arn} names cranium-sim-* things only`);
    }
  }
  // Four statements, those four actions, nothing on '*', no other service and no wildcard action.
  assert.equal([...role.matchAll(/- Sid: /g)].length, 4);
  assert.deepEqual([...role.matchAll(/Action: ([\w:*]+)$/gm)].map((m) => m[1]).sort(), [
    'iot:Connect',
    'iot:Publish',
    'iot:Receive',
    'iot:Subscribe',
    'sts:AssumeRole',
  ]);
  assert.equal(/Resource: '\*'/.test(role), false);
  assert.equal(role.includes('iot:*'), false);
  // Credentials for a page last 15 minutes; the role allows no session longer than an hour.
  assert.ok(role.includes('MaxSessionDuration: 3600'));
});

test("only the API's role may assume a simulated board's role, through a policy of its own", () => {
  const role = block(template, 'SimBoardRole');
  const trust = block(role, 'AssumeRolePolicyDocument', 6);
  assert.equal([...trust.matchAll(/- Effect:/g)].length, 1);
  assert.ok(trust.includes('AWS: !GetAtt ApiRole.Arn'));
  assert.ok(trust.includes('Action: sts:AssumeRole'));
  assert.equal(/Service:|Federated:|AWS: '\*'|:root/.test(trust), false);

  const assume = block(template, 'ApiAssumesSimBoardRole');
  assert.ok(assume.includes('Type: AWS::IAM::Policy'));
  assert.ok(assume.includes('- !Ref ApiRole'));
  assert.equal([...assume.matchAll(/- !Ref /g)].length, 1, 'on the API role alone');
  const text = statement(assume, 'AssumeSimBoardRole');
  assert.ok(text.includes('Action: sts:AssumeRole'));
  assert.ok(text.includes('Resource: !GetAtt SimBoardRole.Arn'));
  // ApiRole itself never names it: the two would wait for each other.
  assert.equal(block(template, 'ApiRole').includes('SimBoardRole'), false);
  // And no other role may assume anything of the kind.
  assert.equal(template.split('!GetAtt SimBoardRole.Arn').length - 1, 2, 'the API policy and the API function');
});

test("the API function is told the simulated board's role, for the credentials it hands out", () => {
  const variables = block(block(template, 'ApiFn'), 'Variables', 8);
  assert.ok(variables.includes('SIM_BOARD_ROLE_ARN: !GetAtt SimBoardRole.Arn'));
});

test("a simulated board's role has those four statements and nothing else: an Allow of one action on !Sub ARNs", () => {
  const policy = block(block(template, 'SimBoardRole'), 'Policies', 6);
  const lines = policy
    .split('Statement:\n')[1]
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
  for (const line of lines) {
    // No NotResource, NotAction, Condition, bare '*' or statement without a Sid can slip in beside them.
    assert.match(
      line.trim(),
      /^(- Sid: \w+|Effect: Allow|Action: iot:(?:Connect|Publish|Subscribe|Receive)|Resource:(?: !Sub '[^'*]*cranium-sim-\*[^']*')?|- !Sub '[^'*]*cranium-sim-\*[^']*')$/,
      line
    );
  }
});

test("the API assumes a simulated board's role only with a session policy of its own", () => {
  // Phase 3.2's credentials route: every AssumeRole the API makes names a session policy where it is made,
  // and never the role's own cranium-sim-*, so a page's credentials reach one thing (docs/board-simulator.md).
  const src = new URL('../src/', import.meta.url);
  for (const name of readdirSync(src, { recursive: true }).filter((file) => file.endsWith('.mjs'))) {
    const code = readFileSync(new URL(name, src), 'utf8');
    for (const match of code.matchAll(/new AssumeRoleCommand\(/g)) {
      const call = code.slice(match.index, match.index + 600);
      assert.match(call, /\bPolicy\b/, `${name}: an AssumeRole with no session policy`);
      assert.doesNotMatch(call, /cranium-sim-\*/, `${name}: a session policy for every simulated board`);
    }
  }
});
