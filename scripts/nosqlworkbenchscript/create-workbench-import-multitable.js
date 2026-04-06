// Model Generator (AWS SDK v3 compatible) - Multi-table, Project-aware
// Generates a single NoSQL Workbench model containing multiple DynamoDB tables.
//
// Usage:
//   node create-workbench-import.js <ProjectName> <Region> <TableA> <TableB> ...
//   node create-workbench-import.js MyProject us-east-1 TableA TableB
//
// Env:
//   CONTINUE_ON_ERROR=1   -> skip failing tables instead of exiting

const { DynamoDBClient, DescribeTableCommand, ScanCommand } = require('@aws-sdk/client-dynamodb');
const os = require('os');

function usage() {
  console.error('Usage:');
  console.error('  node create-workbench-import.js <ProjectName> <Region> <TableA> <TableB> ...');
  process.exit(1);
}

const argv = process.argv.slice(2);
if (argv.length < 3) usage();

const PROJECT_NAME = argv[0];
const REGION = argv[1];
const TABLES = argv.slice(2);

const CONTINUE_ON_ERROR = (process.env.CONTINUE_ON_ERROR || '').toString() === '1';

const dynamodb = new DynamoDBClient({ region: REGION });

const UserName = os.userInfo().username || '';
const now = new Date();

const ModelMetadata = {
  Author: UserName,
  DateCreated: now.toDateString() + ' ' + now.toTimeString(),
  DateLastModified: now.toDateString() + ' ' + now.toTimeString(),
  Description: `NoSQL Workbench project ${PROJECT_NAME} generated from DynamoDB tables: ${TABLES.join(', ')}`,
  AWSService: 'Amazon DynamoDB',
  Version: '2.0',
  Region: REGION
};

function attrTypeFromValue(valueObj) {
  try {
    return Object.keys(valueObj || {})[0] || 'S';
  } catch {
    return 'S';
  }
}

async function buildTableModel(tableName) {
  const describeData = await dynamodb.send(
    new DescribeTableCommand({ TableName: tableName })
  );

  const t = describeData.Table;
  if (!t) throw new Error(`DescribeTable returned no Table metadata for ${tableName}`);

  const ks = t.KeySchema || [];
  const ads = t.AttributeDefinitions || [];

  if (ks.length < 1) throw new Error(`KeySchema missing for ${tableName}`);

  const pkName = ks[0].AttributeName;
  const pkType = (ads.find(a => a.AttributeName === pkName) || {}).AttributeType || 'S';

  const skName = ks.length > 1 ? ks[1].AttributeName : null;
  const skType = skName
    ? ((ads.find(a => a.AttributeName === skName) || {}).AttributeType || 'S')
    : null;

  const KeyAttributes = {
    PartitionKey: { AttributeName: pkName, AttributeType: pkType }
  };
  if (skName) {
    KeyAttributes.SortKey = { AttributeName: skName, AttributeType: skType };
  }

  const knownAttrs = new Map();
  ads.forEach(a => knownAttrs.set(a.AttributeName, a.AttributeType));
  knownAttrs.set(pkName, pkType);
  if (skName) knownAttrs.set(skName, skType);

  const GlobalSecondaryIndexes = [];
  if (t.GlobalSecondaryIndexes) {
    t.GlobalSecondaryIndexes.forEach(gsi => {
      const gks = gsi.KeySchema || [];
      if (gks.length < 1) return;

      const gpk = gks[0].AttributeName;
      const gpkType = (ads.find(a => a.AttributeName === gpk) || {}).AttributeType || 'S';

      const gsk = gks.length > 1 ? gks[1].AttributeName : null;
      const gskType = gsk
        ? ((ads.find(a => a.AttributeName === gsk) || {}).AttributeType || 'S')
        : null;

      const gka = {
        PartitionKey: { AttributeName: gpk, AttributeType: gpkType }
      };
      if (gsk) {
        gka.SortKey = { AttributeName: gsk, AttributeType: gskType };
      }

      GlobalSecondaryIndexes.push({
        IndexName: gsi.IndexName,
        Projection: gsi.Projection,
        KeyAttributes: gka
      });
    });
  }

  const scanData = await dynamodb.send(
    new ScanCommand({ TableName: tableName })
  );

  const TableData = [];
  if (scanData.Items) {
    scanData.Items.forEach(item => {
      const cleanItem = {};
      Object.entries(item).forEach(([attr, value]) => {
        const type = attrTypeFromValue(value);
        if (!knownAttrs.has(attr)) knownAttrs.set(attr, type);
        if (type !== 'NULL') cleanItem[attr] = value;
      });
      TableData.push(cleanItem);
    });
  }

  const NonKeyAttributes = Array.from(knownAttrs.entries())
    .filter(([name]) => ![pkName, skName].includes(name))
    .map(([AttributeName, AttributeType]) => ({ AttributeName, AttributeType }))
    .sort((a, b) => a.AttributeName.localeCompare(b.AttributeName));

  return {
    TableName: tableName,
    KeyAttributes,
    NonKeyAttributes,
    GlobalSecondaryIndexes,
    TableData
  };
}

async function run() {
  const model = {
    ModelName: PROJECT_NAME,
    ModelMetadata,
    DataModel: []
  };

  const failures = [];

  for (const tableName of TABLES) {
    try {
      const tableModel = await buildTableModel(tableName);
      model.DataModel.push(tableModel);
    } catch (err) {
      failures.push({ tableName, message: err?.message });
      if (!CONTINUE_ON_ERROR) {
        console.error(`Failed on table "${tableName}"`);
        console.error(err);
        process.exit(1);
      }
    }
  }

  if (failures.length > 0) {
    console.error('Some tables failed and were skipped:');
    console.error(JSON.stringify(failures, null, 2));
  }

  console.log(JSON.stringify(model, null, 2));
}

run().catch(err => {
  console.error('Fatal error');
  console.error(err);
  process.exit(1);
});
