const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const TEST_DATA_DIR = path.join(ROOT_DIR, '.codex-run', 'test-data');
const PORT = 3130;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let index = 0; index < 50; index += 1) {
    try {
      const response = await fetch(`http://localhost:${PORT}/health`);
      if (response.ok) return;
    } catch {
      await sleep(100);
    }
  }

  throw new Error('Server did not become ready');
}

async function request(pathname, options = {}) {
  const response = await fetch(`http://localhost:${PORT}${pathname}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  return { status: response.status, body };
}

function prepareData() {
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(TEST_DATA_DIR, 'stock'), { recursive: true });
  fs.writeFileSync(
    path.join(TEST_DATA_DIR, 'stock', 'k12.txt'),
    ['a1----p1', 'a2----p2', 'a3----p3'].join('\n') + '\n',
    'utf8'
  );
}

async function main() {
  prepareData();

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: TEST_DATA_DIR
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  try {
    await waitForServer();

    const created = await request('/api/admin/cdk/create', {
      method: 'POST',
      body: JSON.stringify({ product: 'k12', qty: 2, count: 1 })
    });
    if (created.status !== 201) {
      throw new Error(`Create CDK failed: ${JSON.stringify(created.body)}`);
    }

    const cdk = created.body.cdks[0];
    const redeemed = await request('/api/redeem', {
      method: 'POST',
      body: JSON.stringify({ cdk })
    });
    if (redeemed.status !== 200 || redeemed.body.accounts.length !== 2) {
      throw new Error(`Redeem failed: ${JSON.stringify(redeemed.body)}`);
    }

    const secondRedeem = await request('/api/redeem', {
      method: 'POST',
      body: JSON.stringify({ cdk })
    });
    if (secondRedeem.status !== 409) {
      throw new Error(`Second redeem should fail: ${JSON.stringify(secondRedeem.body)}`);
    }

    const remaining = fs
      .readFileSync(path.join(TEST_DATA_DIR, 'stock', 'k12.txt'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    const sold = fs
      .readFileSync(path.join(TEST_DATA_DIR, 'sold', 'k12.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);

    if (remaining.length !== 1) {
      throw new Error(`Expected 1 remaining account, got ${remaining.length}`);
    }
    if (sold.length !== 2) {
      throw new Error(`Expected 2 sold records, got ${sold.length}`);
    }

    console.log(JSON.stringify({
      cdk,
      redeemed: redeemed.body.accounts,
      secondRedeemStatus: secondRedeem.status,
      remaining: remaining.length,
      sold: sold.length
    }, null, 2));
  } catch (error) {
    console.error(error);
    if (stdout) console.error(stdout);
    if (stderr) console.error(stderr);
    process.exitCode = 1;
  } finally {
    child.kill();
  }
}

main();
