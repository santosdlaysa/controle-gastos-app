// Os testes NUNCA usam o DATABASE_URL do ambiente/.env (produção).
// O servidor (getDb) passa a apontar só para o Postgres local de testes,
// ou para nada quando TEST_DATABASE_URL não está definido.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "";
