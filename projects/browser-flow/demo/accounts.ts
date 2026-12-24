import { createCredentials } from '../src/server/credentials/credentials'
import { createSecretKey } from '../src/server/credentials/secret-key'
import { demoAccount } from './site'

export const demoCredentials = {
  'demo-mypage': { ID: demoAccount.id, パスワード: demoAccount.password },
  'demo-login-failure': { ID: demoAccount.id, パスワード: 'wrong-password' },
}

export async function registerDemoAccounts(dataDir: string, keysDir: string, origin: string) {
  const credentials = createCredentials(dataDir, createSecretKey(keysDir))
  for (const [id, values] of Object.entries(demoCredentials))
    for (const [name, value] of Object.entries(values))
      await credentials.save(id, { origin, name, value })
}
