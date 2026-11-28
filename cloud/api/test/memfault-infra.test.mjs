// Tests for what infra/template.yaml promises of Memfault (docs/memfault.md): a board publishes its chunks on
// its own topic and on nothing else of the kind, one rule hands them to the forwarder and logs what it cannot
// hand over, the project key lives in a secret that the stack makes empty, and each role is allowed exactly
// what it needs. Read as indented text, as in infra.test.mjs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

/** Every action a role's policies allow, as written: not the trust policy's. */
function allowed(role) {
  const policies = role.includes('Policies:') ? role.slice(role.indexOf('Policies:')) : role;
  return [...policies.matchAll(/^\s*(?:Action: |- )([a-z0-9-]+:[A-Za-z*]+)$/gm)].map((match) => match[1]);
}

const resources = template.split(/\n(?= {2}\w+:\n)/);

test('a board publishes its chunks on its own memfault topic, and never subscribes or listens there', () => {
  const policy = block(template, 'DevicePolicy');
  const statements = policy.split(/\n {10}- Effect: /).slice(1);
  const of = (action) => statements.find((text) => text.includes(`Action: ${action}\n`));
  assert.ok(of('iot:Publish').includes(`- !Sub '${ARN}:topic/cranium/${OWN}/memfault'`));
  assert.equal(policy.split('/memfault').length - 1, 1);
  for (const action of ['iot:Subscribe', 'iot:Receive', 'iot:Connect'])
    assert.equal(of(action).includes('/memfault'), false, action);
  // The answers come on the commands topic the board already has: nothing new to subscribe to.
  assert.ok(of('iot:Subscribe').includes(`topicfilter/cranium/${OWN}/commands'`));
  assert.equal(/cranium\/\+|cranium\/#|cranium\/\*/.test(policy), false);
});

test('the rule hands every chunk to the forwarder, as base64, with the board from the topic, and logs what it cannot', () => {
  const rule = block(template, 'MemfaultRule');
  const sql = rule
    .split('Sql: >-\n')[1]
    .split('\n')
    .slice(0, 2)
    .map((line) => line.trim())
    .join(' ');
  assert.equal(
    sql,
    "SELECT encode(*, 'base64') AS frame, topic(2) AS thing, timestamp() AS received FROM 'cranium/+/memfault' " +
      "WHERE startswith(topic(2), 'cranium-')"
  );
  for (const line of [
    'Type: AWS::IoT::TopicRule',
    "AwsIotSqlVersion: '2016-03-23'",
    'RuleDisabled: false',
    'FunctionArn: !GetAtt MemfaultFn.Arn',
  ])
    assert.ok(rule.includes(line), line);
  assert.equal(/Republish|S3:|DynamoDBv2/.test(rule), false);
  const error = block(rule, 'ErrorAction', 8);
  assert.ok(error.includes('CloudwatchLogs:'));
  assert.ok(error.includes('LogGroupName: !Ref MemfaultRuleErrorLogGroup'));
  assert.ok(error.includes('RoleArn: !GetAtt MemfaultRuleErrorRole.Arn'));
  assert.ok(block(template, 'MemfaultRuleErrorLogGroup').includes('RetentionInDays: 90'));

  const permission = block(template, 'MemfaultPermission');
  for (const line of [
    'FunctionName: !Ref MemfaultFn',
    'Principal: iot.amazonaws.com',
    'SourceAccount: !Ref AWS::AccountId',
    'SourceArn: !GetAtt MemfaultRule.Arn',
    'Action: lambda:InvokeFunction',
  ])
    assert.ok(permission.includes(line), line);
  // Exactly one way into the forwarder.
  assert.equal(
    resources.filter(
      (text) => text.includes('Type: AWS::Lambda::Permission') && text.includes('FunctionName: !Ref MemfaultFn')
    ).length,
    1
  );
  // And only one rule reads the memfault topics.
  assert.equal(template.split("FROM 'cranium/+/memfault'").length - 1, 1);
});

test("the rule's error log may be written by AWS IoT for this account's rules, and nothing else", () => {
  const role = block(template, 'MemfaultRuleErrorRole');
  assert.ok(role.includes('Service: iot.amazonaws.com'));
  assert.match(role, /aws:SourceAccount: !Ref AWS::AccountId/);
  assert.ok(role.includes(`aws:SourceArn: !Sub '${ARN}:rule/*'`));
  assert.deepEqual(allowed(role), ['logs:CreateLogStream', 'logs:DescribeLogStreams', 'logs:PutLogEvents']);
  assert.ok(statement(role, 'WriteRuleErrors').includes('Resource: !GetAtt MemfaultRuleErrorLogGroup.Arn'));
  assert.equal(/Resource: '\*'/.test(role), false);
});

test('the project key is a secret the stack makes empty, and no key is ever in the template', () => {
  const secret = block(template, 'MemfaultProjectKey');
  assert.ok(secret.includes('Type: AWS::SecretsManager::Secret'));
  assert.ok(secret.includes("Name: !Sub '${AWS::StackName}/memfault-project-key'"));
  assert.equal(/SecretString|GenerateSecretString/.test(secret), false);
  // Its ARN is an output, for cloud/deploy.sh; the key itself is neither a parameter nor an output.
  assert.ok(block(block(template, 'Outputs', 0), 'MemfaultProjectKeyArn').includes('Value: !Ref MemfaultProjectKey'));
  assert.equal(/^ {2}MemfaultProjectKey\w*:\n {4}Type: String/m.test(template), false);
  assert.equal(/SecretString/.test(template), false);
});

test('the forwarder has its own log and role, is not retried, and is told the secret, the host and where our copy goes', () => {
  const fn = block(template, 'MemfaultFn');
  for (const line of [
    'Type: AWS::Lambda::Function',
    'Handler: memfault.handler',
    'Role: !GetAtt MemfaultRole.Arn',
    'Code: ../api/src',
    'Runtime: nodejs22.x',
    '- arm64',
    'LogGroup: !Ref MemfaultLogGroup',
    'DependsOn: MemfaultLogGroup',
    'Timeout: 15',
    '${DeployedCommit} (${DeployedTree})',
  ])
    assert.ok(fn.includes(line), line);
  assert.deepEqual(
    [...block(fn, 'Variables', 8).matchAll(/^ {10}(\w+):/gm)].map((match) => match[1]),
    ['MEMFAULT_KEY_SECRET_ARN', 'MEMFAULT_CHUNKS_HOST', 'EVENTS_TABLE', 'FIRMWARE_BUCKET']
  );
  // From console 2.32.0, our own copy of what it forwards (lib/own-memfault.mjs).
  assert.ok(fn.includes('EVENTS_TABLE: !Ref EventsTable'));
  assert.ok(fn.includes('FIRMWARE_BUCKET: !Ref FirmwareBucket'));
  assert.ok(fn.includes('MEMFAULT_KEY_SECRET_ARN: !Ref MemfaultProjectKey'));
  assert.ok(fn.includes('MEMFAULT_CHUNKS_HOST: !Ref MemfaultChunksHost'));
  assert.ok(block(template, 'MemfaultLogGroup').includes('RetentionInDays: 90'));
  const retries = block(template, 'MemfaultFnInvokeConfig');
  assert.ok(retries.includes('FunctionName: !Ref MemfaultFn'));
  assert.ok(retries.includes('MaximumRetryAttempts: 0'));
  assert.ok(retries.includes('MaximumEventAgeInSeconds: 60'));
  assert.ok(block(block(template, 'Outputs', 0), 'MemfaultFunctionName').includes('Value: !Ref MemfaultFn'));
});

test("the forwarder's role: its log, the key, the boards' commands topics, the boards' own items and the symbols, and nothing else", () => {
  const role = block(template, 'MemfaultRole');
  assert.ok(role.includes('Service: lambda.amazonaws.com'));
  assert.deepEqual(
    [...role.matchAll(/- Sid: (\w+)/g)].map((match) => match[1]),
    ['WriteOwnLog', 'ReadProjectKey', 'AnswerBoards', 'KeepOwnCopy', 'ReadSymbols']
  );
  assert.deepEqual(allowed(role), [
    'logs:CreateLogStream',
    'logs:PutLogEvents',
    'secretsmanager:GetSecretValue',
    'iot:Publish',
    'dynamodb:GetItem',
    'dynamodb:PutItem',
    'dynamodb:DeleteItem',
    's3:GetObject',
  ]);
  // Our own copy: the boards' own partitions of the events table, and the builds' symbols, nothing more.
  const keep = statement(role, 'KeepOwnCopy');
  assert.ok(keep.includes('Resource: !GetAtt EventsTable.Arn'));
  assert.ok(keep.includes("- 'cranium-*'"));
  assert.ok(statement(role, 'ReadSymbols').includes("Resource: !Sub '${FirmwareBucket.Arn}/symbols/*'"));
  assert.ok(statement(role, 'WriteOwnLog').includes('Resource: !GetAtt MemfaultLogGroup.Arn'));
  assert.ok(statement(role, 'ReadProjectKey').includes('Resource: !Ref MemfaultProjectKey'));
  assert.ok(statement(role, 'AnswerBoards').includes(`Resource: !Sub '${ARN}:topic/cranium/cranium-*/commands'`));
  assert.equal(/Resource: '\*'/.test(role), false);
});

test('no other role may read the key; the API may only see whether there is one', () => {
  for (const name of ['EventsRole', 'WebRole', 'LocationRole', 'SignInScopeRole', 'PresignRole']) {
    assert.equal(block(template, name).includes('secretsmanager:GetSecretValue'), false, name);
  }
  // The forwarder's project key, the API's Memfault token, and the API's Wi-Fi defaults: one reader each,
  // and the Memfault token a second, the rollouts' schedule (the health gate and the alert rules).
  assert.equal(template.split('secretsmanager:GetSecretValue').length - 1, 4);
  const tick = block(template, 'RolloutTickRole');
  assert.equal(tick.split('secretsmanager:GetSecretValue').length - 1, 1);
  assert.ok(statement(tick, 'ReadMemfaultOrgToken').includes('Resource: !Ref MemfaultOrgToken'));
  assert.equal(tick.includes('MemfaultProjectKey'), false);
  const api = block(template, 'ApiRole');
  const see = statement(api, 'SeeMemfaultKey');
  assert.ok(see.includes('Action: secretsmanager:DescribeSecret\n'));
  assert.ok(see.includes('Resource: !Ref MemfaultProjectKey'));
  assert.deepEqual(
    allowed(api).filter((action) => action.startsWith('secretsmanager:')),
    ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue', 'secretsmanager:GetSecretValue']
  );
  // The API's GetSecretValue is on the Memfault token and Board setup's Wi-Fi defaults, and on nothing else:
  // never the project key.
  for (const sid of [...api.matchAll(/- Sid: (\w+)/g)].map((match) => match[1])) {
    const text = statement(api, sid);
    if (text.includes('secretsmanager:GetSecretValue')) {
      assert.ok(['ReadMemfaultOrgToken', 'ReadWifiDefaults'].includes(sid), sid);
      assert.equal(text.includes('MemfaultProjectKey'), false);
    }
  }
  const variables = block(block(template, 'ApiFn'), 'Variables', 8);
  for (const line of [
    'MEMFAULT_KEY_SECRET_ARN: !Ref MemfaultProjectKey',
    'MEMFAULT_ORG_SLUG: !Ref MemfaultOrgSlug',
    'MEMFAULT_PROJECT_SLUG: !Ref MemfaultProjectSlug',
  ])
    assert.ok(variables.includes(line), line);
});

test("the parameters: two hosts of Memfault's chunks API, nRF Cloud's first, and slugs that are no secret", () => {
  const parameters = block(template, 'Parameters', 0);
  const host = block(parameters, 'MemfaultChunksHost');
  assert.ok(host.includes('Default: chunks-nrf.memfault.com'));
  assert.ok(host.includes('AllowedValues: [chunks-nrf.memfault.com, chunks.memfault.com]'));
  for (const name of ['MemfaultOrgSlug', 'MemfaultProjectSlug']) {
    const slug = block(parameters, name);
    assert.ok(slug.includes("Default: ''"), name);
    assert.ok(slug.includes("AllowedPattern: '^$|^[a-z0-9][a-z0-9-]{0,62}$'"), name);
    assert.equal(slug.includes('NoEcho'), false, name);
  }
});

test('deploy.sh stores the key from its file, by its digest, and never prints it or makes it a parameter', () => {
  const deploy = read('deploy.sh');
  assert.ok(deploy.includes('MEMFAULT_KEY_FILE="$HOME/.cranium/memfault_project_key"'));
  assert.ok(deploy.includes('--secret-string "file://$file"'));
  assert.ok(deploy.includes('store_secret_file "$MEMFAULT_KEY_FILE" MemfaultProjectKeyArn'));
  assert.ok(deploy.includes('--client-request-token "$token"'));
  assert.equal(/cat "\$MEMFAULT_KEY_FILE"|\$\(cat|echo "\$\(<|MemfaultProjectKey=/.test(deploy), false);
  assert.ok(deploy.includes('MemfaultChunksHost=*'));
});

test('the Memfault token is a secret the stack makes empty, read by the API and the rollouts alone, stored by deploy.sh and the workflow', () => {
  const secret = block(template, 'MemfaultOrgToken');
  assert.ok(secret.includes('Type: AWS::SecretsManager::Secret'));
  assert.ok(secret.includes("Name: !Sub '${AWS::StackName}/memfault-org-token'"));
  assert.equal(/SecretString|GenerateSecretString/.test(secret), false);
  assert.ok(block(block(template, 'Outputs', 0), 'MemfaultOrgTokenArn').includes('Value: !Ref MemfaultOrgToken'));
  const reading = statement(block(template, 'ApiRole'), 'ReadMemfaultOrgToken');
  assert.ok(reading.includes('Action: secretsmanager:GetSecretValue\n'));
  assert.ok(reading.includes('Resource: !Ref MemfaultOrgToken'));
  // The API's role and environment, the rollouts' schedule's, and the output name it; nothing else does.
  assert.equal(template.split('!Ref MemfaultOrgToken').length - 1, 5);
  assert.ok(
    block(block(template, 'RolloutTickFn'), 'Variables', 8).includes('MEMFAULT_TOKEN_SECRET_ARN: !Ref MemfaultOrgToken')
  );
  assert.equal(block(template, 'MemfaultRole').includes('MemfaultOrgToken'), false);
  assert.ok(
    block(block(template, 'ApiFn'), 'Variables', 8).includes('MEMFAULT_TOKEN_SECRET_ARN: !Ref MemfaultOrgToken')
  );
  assert.equal(block(block(template, 'MemfaultFn'), 'Variables', 8).includes('TOKEN'), false);

  const deploy = read('deploy.sh');
  assert.ok(deploy.includes('MEMFAULT_TOKEN_FILE="$HOME/.cranium/memfault_org_token"'));
  assert.ok(deploy.includes('store_secret_file "$MEMFAULT_TOKEN_FILE" MemfaultOrgTokenArn'));
  assert.equal(/cat "\$file"|cat "\$MEMFAULT_TOKEN_FILE"|MemfaultOrgToken=/.test(deploy), false);
  const workflow = read('../.github/workflows/deploy-console.yml');
  assert.ok(workflow.includes('MEMFAULT_ORG_TOKEN: ${{ secrets.MEMFAULT_ORG_TOKEN }}'));
  assert.ok(workflow.includes(`printf '%s' "$MEMFAULT_ORG_TOKEN" > "$HOME/.cranium/memfault_org_token"`));
  assert.ok(workflow.includes('rm -f "$HOME/.cranium/memfault_project_key" "$HOME/.cranium/memfault_org_token"'));
  assert.equal(/echo "\$MEMFAULT_ORG_TOKEN"/.test(workflow), false);
});
