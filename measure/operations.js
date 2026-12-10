import assert from 'node:assert/strict';

export async function present(page, text) {
  await page.getByRole('heading', { name: text, exact: true }).waitFor();
  await page.locator('main[aria-busy="false"]').waitFor();
}

function navigation(page, label) {
  return page.getByRole('navigation', { name: '工位' }).getByRole('link', { name: label, exact: true });
}

export async function visit(page, label) {
  await navigation(page, label).click();
  await present(page, label);
}
export async function inspection(page, id, at, temperature, evidence, outcome) {
  await page.getByLabel('原料批次', { exact: true }).selectOption(id);
  await page.getByLabel('现场分钟', { exact: true }).fill(String(at));
  await page.getByLabel('温度（十分之一摄氏度）').fill(String(temperature));
  await page.getByLabel('收检凭证', { exact: true }).fill(evidence);
  await page.getByRole('button', { name: '保存收检' }).click();
  const row = page.getByRole('table', { name: '原料与可用余量' }).getByRole('row').filter({ hasText: id });
  await row.locator('[data-state="' + outcome + '"]').waitFor();
  await present(page, '原料收检');
}

export async function scale(page, label) {
  await page.getByLabel('批次名称').fill(label);
  await page.locator('[name=use-L-101]').fill('5000');
  await page.locator('[name=use-L-102]').fill('3000');
  assert.match(await page.locator('output').textContent(), /投入 8 kg · 包装净重 6 kg · 差额 0 kg/);
  await page.getByRole('button', { name: '登记分装' }).click();
  await present(page, label);
  assert.equal(await page.locator('.section-title [data-state]').getAttribute('data-state'), 'prepared');
  return page.url();
}

export async function disposition(page, label, kind, at, note, state, settings) {
  const control = page.getByRole('button', { name: kind, exact: true });
  const form = page.locator('form').filter({ has: control });
  await form.getByLabel('现场分钟').fill(String(at));
  await form.getByLabel('办理凭证').fill(note);
  if (settings?.sample) await form.getByLabel('单包净重（克）').fill(String(settings.sample));
  await control.click();
  await page.locator('.section-title [data-state="' + state + '"]').waitFor();
  await present(page, label);
}

export async function scanState(page, expected, target) {
  if (target) await page.goto(target);
  else await page.reload();
  await present(page, '青桥梨干');
  const state = await page.locator('.section-title [data-state]').getAttribute('data-state');
  assert.equal(state, expected);
  const frozen = await page.getByRole('table', { name: '原料去向' }).innerText();
  assert.match(frozen, /L-101/);
  assert.match(frozen, /L-102/);
  const seal = await page.locator('[data-seal]').textContent();
  assert.match(seal, /^[a-f0-9]{64}$/);
  assert.equal(await page.getByRole('navigation').count(), 0);
  return { frozen, seal, state };
}

export async function audit(page) {
  const worker = page.waitForEvent('worker');
  await page.getByRole('button', { name: '展开批次谱系' }).click();
  const started = await worker;
  assert.match(started.url(), /\/assets\/lineage-worker\.js$/);
  const rows = page.getByRole('table', { name: '谱系投入' }).getByRole('row');
  await rows.filter({ hasText: 'L-101' }).locator('[data-state=held]').waitFor();
  await page.getByLabel('选择原料证据').selectOption('L-102');
  const log = page.getByRole('table', { name: '原料 L-102 · 可加工' });
  assert.match(await log.innerText(), /河岔收货凭证/);
  const pending = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载台账 CSV' }).click();
  const download = await pending;
  assert.match(download.suggestedFilename(), /^audit-P-/);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString().replace(/P-[0-9a-f-]{36}/g, '<批次编号>');
  assert.match(csv, /北坡补检/);
  assert.match(csv, /"是"/);
  return csv;
}

export async function openReceipt(page, receipt) {
  await page.goto(new URL('/receipt/' + receipt, page.url()).href);
  await present(page, receipt);
  return (await (await fetch(new URL('/v1/receipt/' + receipt, page.url()).href)).json());
}

export async function submitDispute(page, receipt, at, note) {
  await page.getByLabel('现场分钟').fill(String(at));
  await page.getByLabel(/异议说明/).fill(note);
  await page.getByRole('button', { name: '提交凭证异议' }).click();
  await page.getByRole('button', { name: '办妥复查' }).waitFor();
  await page.locator('[data-state=suspended]', { hasText: '复查中' }).first().waitFor();
}

export async function settleRecheck(page, at, note, replacement) {
  await page.getByLabel('现场分钟').fill(String(at));
  await page.getByLabel('复查结论').fill(note);
  if (replacement) await page.getByLabel(/替代凭证编号/).fill(replacement);
  await page.getByRole('button', { name: '办妥复查' }).click();
  await page.getByRole('button', { name: '提交凭证异议' }).waitFor();
}
