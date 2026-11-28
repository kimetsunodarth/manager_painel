const USER_SELECTORS = ['input#j_username', 'input[name="j_username"]', 'input#username', 'input[name="username"]', 'input[type="email"]'];
const PASSWORD_SELECTORS = ['input#j_password', 'input[name="j_password"]', 'input#password', 'input[name="password"]', 'input[type="password"]'];

async function findInput(page, selectors) {
  for (const frame of page.frames()) {
    for (const selector of selectors) {
      const input = frame.locator(selector).first();
      if (await input.count().catch(() => 0)) return input;
    }
  }
  return null;
}

async function submitLogin(page) {
  for (const frame of page.frames()) {
    const explicit = frame.locator('#logOnFormSubmit, button#logOnFormSubmit').first();
    if (await explicit.count().catch(() => 0)) {
      await explicit.click().catch(() => {});
      return true;
    }
    const buttons = frame.locator('button');
    const count = await buttons.count().catch(() => 0);
    for (let i = 0; i < Math.min(count, 30); i++) {
      const button = buttons.nth(i);
      const label = await button.innerText().catch(() => '');
      if (/continue|next|sign in|log on|login/i.test(label)) {
        await button.click().catch(() => {});
        return true;
      }
    }
    const submit = frame.locator('input[type="submit"]').first();
    if (await submit.count().catch(() => 0)) {
      await submit.click().catch(() => {});
      return true;
    }
  }
  return false;
}

async function waitForPageChange(page, action) {
  const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
  await action();
  await Promise.race([navigation, page.waitForTimeout(4000)]);
}

export async function authenticateAndOpenSapPam(page, credentials) {
  await page.goto('https://apps.support.sap.com/sap/support/pam', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  if (page.url().includes('accounts.sap.com')) {
    const user = await findInput(page, USER_SELECTORS);
    if (user) {
      await user.fill(credentials.suser);
      await waitForPageChange(page, () => submitLogin(page));
    }
    const password = await findInput(page, PASSWORD_SELECTORS);
    if (password) {
      await password.fill(credentials.password);
      await waitForPageChange(page, () => submitLogin(page));
    }
  }

  await page.goto('https://userapps.support.sap.com/sap/support/pam/pam.html#ts=0', {
    waitUntil: 'domcontentloaded', timeout: 60000,
  }).catch(() => {});
  if (page.url().includes('accounts.sap.com')) {
    throw new Error('O login SAP não foi concluído. Verifique o S-User, a senha e se a conta exige uma etapa MFA.');
  }
  try {
    await page.waitForSelector('#pamSearchField', { state: 'visible', timeout: 60000 });
  } catch {
    throw new Error('O login SAP foi concluído, mas o PAM não carregou a busca em 60 segundos.');
  }
}
