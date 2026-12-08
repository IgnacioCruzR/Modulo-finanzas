const { JwtService } = require('@nestjs/jwt');

const { FINANZAS_TEST_ISOLATED, DB_HOST, DB_NAME, JWT_SECRET } = process.env;
if (FINANZAS_TEST_ISOLATED !== '1' || DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(DB_HOST) || !JWT_SECRET) {
  throw new Error('El token de QA requiere un clúster aislado y un secreto efímero.');
}

const token = new JwtService({ secret: JWT_SECRET }).sign({ sub: 1, username: 'admin-qa', role: 'ADMIN' }, { expiresIn: '15m' });
process.stdout.write(token);
