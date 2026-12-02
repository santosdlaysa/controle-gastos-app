// Sobe o Postgres LOCAL usado pelos testes de integração (Docker).
// Nunca aponta para o banco de produção.
//
//   pnpm test:db
//   TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/orgenyx_test pnpm test
import { execSync } from "node:child_process";

const NAME = "orgenyx-test-pg";
const run = (cmd) => execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

let exists = false;
try {
  exists = run(`docker ps -a --filter name=^/${NAME}$ --format "{{.Names}}"`) === NAME;
} catch {
  console.error("Docker não está disponível. Inicie o Docker Desktop e tente de novo.");
  process.exit(1);
}

if (exists) {
  run(`docker start ${NAME}`);
} else {
  run(`docker run -d --name ${NAME} -e POSTGRES_PASSWORD=test -e POSTGRES_DB=orgenyx_test -p 54329:5432 postgres:16`);
}

for (let i = 0; i < 30; i++) {
  try {
    run(`docker exec ${NAME} pg_isready -U postgres -d orgenyx_test`);
    console.log("Postgres de testes pronto em localhost:54329.");
    console.log("Defina TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/orgenyx_test e rode pnpm test.");
    process.exit(0);
  } catch {
    await new Promise((r) => setTimeout(r, 1000));
  }
}
console.error("Postgres de testes não ficou pronto a tempo.");
process.exit(1);
