import { describe, expect, it } from "vitest";

import { isSecretTerminalCommand, redactTerminalCommand } from "./terminalCommandRedaction";

// Each secret rule: [rule, command, redacted form].
const SECRET_CASES: ReadonlyArray<readonly [string, string, string]> = [
  ["sk- token", "codex --key sk-proj-abcdefgh123", "codex --key [redacted]"],
  ["sk_ token", "stripe login sk_live_abcdefgh", "stripe login [redacted]"],
  ["pk_ token", "echo pk_test_abcdefgh", "echo [redacted]"],
  ["rk_ token", "echo rk_live_abcdefgh", "echo [redacted]"],
  ["ghp_ token", "gh auth login ghp_abcdefghijkl", "gh auth login [redacted]"],
  ["gho_ token", "echo gho_abcdefghijkl", "echo [redacted]"],
  ["ghs_ token", "echo ghs_abcdefghijkl", "echo [redacted]"],
  ["github_pat_ token", "echo github_pat_11ABCDEFG012", "echo [redacted]"],
  ["glpat- token", "echo glpat-abcdefghijkl", "echo [redacted]"],
  ["xoxb- token", "echo xoxb-1234-abcdefgh", "echo [redacted]"],
  ["xoxp- token", "echo xoxp-1234-abcdefgh", "echo [redacted]"],
  ["AWS key", "echo AKIAABCDEFGHIJKLMNOP", "echo [redacted]"],
  ["Google key", "echo AIzaSyA-abcdefgh_123", "echo [redacted]"],
  ["JWT", "echo eyJhbGciOiJI.eyJzdWIiOiIx.c2ln", "echo [redacted]"],
  [
    "Bearer header value",
    `curl -H "Authorization: Bearer abc123" https://api.example.com`,
    `curl -H "Authorization: [redacted]" https://api.example.com`,
  ],
  [
    "bare Bearer",
    "http GET api.example.com Bearer abc123",
    "http GET api.example.com Bearer [redacted]",
  ],
  [
    "unquoted Authorization header",
    "http api.example.com Authorization:abc123",
    "http api.example.com Authorization:[redacted]",
  ],
  [
    "X-Api-Key header",
    `curl -H 'X-Api-Key: abc123' https://api.example.com`,
    `curl -H 'X-Api-Key: [redacted]' https://api.example.com`,
  ],
  [
    "https credentials",
    "git clone https://me:pw@github.com/a/b",
    "git clone https://[redacted]@github.com/a/b",
  ],
  [
    "non-HTTP credentials",
    "psql postgres://admin:pw@db:5432/app",
    "psql postgres://[redacted]@db:5432/app",
  ],
  [
    "-u user:pass",
    "curl -u admin:hunter2 https://example.com",
    "curl -u [redacted] https://example.com",
  ],
  ["--password value", "tool --password hunter2", "tool --password [redacted]"],
  ["--password= value", "tool --password=hunter2", "tool --password=[redacted]"],
  ["--pass value", "tool --pass hunter2", "tool --pass [redacted]"],
  ["--token value", "tool --token abc", "tool --token [redacted]"],
  ["--secret value", 'tool --secret "a b"', "tool --secret [redacted]"],
  ["--api-key value", "tool --api-key=abc", "tool --api-key=[redacted]"],
  ["mysql -p<value>", "mysql -u root -phunter2 app", "mysql -u root -p[redacted] app"],
  ["mariadb -p<value>", "mariadb -phunter2", "mariadb -p[redacted]"],
  ["sshpass -p", "sshpass -p hunter2 ssh host", "sshpass -p [redacted] ssh host"],
  [
    "docker login -p",
    "docker login -u me -p hunter2 ghcr.io",
    "docker login -u me -p [redacted] ghcr.io",
  ],
  [
    "docker login --password",
    "docker login --password hunter2",
    "docker login --password [redacted]",
  ],
  ["htpasswd -b", "htpasswd -b .htpasswd me hunter2", "htpasswd -b .htpasswd me [redacted]"],
  ["htpasswd -cb", "htpasswd -cb .htpasswd me hunter2", "htpasswd -cb .htpasswd me [redacted]"],
  ["export TOKEN", "export GITHUB_TOKEN=abc", "export GITHUB_TOKEN=[redacted]"],
  ["export SECRET", "export CLIENT_SECRET='a b'", "export CLIENT_SECRET=[redacted]"],
  ["export PASSWORD", "export DB_PASSWORD=pw", "export DB_PASSWORD=[redacted]"],
  ["export PASSWD", "export PGPASSWD=pw", "export PGPASSWD=[redacted]"],
  ["export KEY", "export OPENAI_API_KEY=abc", "export OPENAI_API_KEY=[redacted]"],
  ["export CREDENTIAL", "export GCP_CREDENTIALS=abc", "export GCP_CREDENTIALS=[redacted]"],
  ["export AUTH", "export NPM_AUTH=abc", "export NPM_AUTH=[redacted]"],
  ["second export", "export A=1 API_TOKEN=abc", "export A=[redacted] API_TOKEN=[redacted]"],
  ["fish set -x", "set -x API_TOKEN abc", "set -x API_TOKEN [redacted]"],
  ["fish set -gx", "set -gx API_TOKEN abc; ls", "set -gx API_TOKEN [redacted]; ls"],
  ["PowerShell $env:", '$env:API_TOKEN = "abc"', "$env:API_TOKEN = [redacted]"],
  ["NAME=… cmd", "API_TOKEN=abc npm publish", "API_TOKEN=[redacted] npm publish"],
  ["NAME=… after &&", "cd app && SECRET_KEY=abc ./run", "cd app && SECRET_KEY=[redacted] ./run"],
  ["bare export PASSWORD", "export PASSWORD=hunter2", "export PASSWORD=[redacted]"],
  ["bare TOKEN=… cmd", "TOKEN=abc ./run", "TOKEN=[redacted] ./run"],
  ["bare KEY=… cmd", "KEY=abc cmd", "KEY=[redacted] cmd"],
  ["bare fish set -x", "set -x TOKEN abc", "set -x TOKEN [redacted]"],
  ["NAME_PWD=… cmd", "MYSQL_PWD=x mysql", "MYSQL_PWD=[redacted] mysql"],
  [
    "password= label in an argument",
    "kubectl create secret generic db --from-literal=password=abc",
    "kubectl create secret generic db --from-literal=password=[redacted]",
  ],
  ["password= form field", "curl -d password=hunter2 x.io", "curl -d password=[redacted] x.io"],
  [
    "URL query credentials",
    "curl 'https://x.io/a?page=2&access_token=abc&sig=def#top'",
    "curl 'https://x.io/a?page=2&access_token=[redacted]&sig=[redacted]#top'",
  ],
  [
    "URL query keeps other values",
    "curl https://x.io/a?api_key=abc&page=2",
    "curl https://x.io/a?api_key=[redacted]&page=2",
  ],
];

// Commands that are not secret: [case, command, redacted form for a model].
const SAFE_CASES: ReadonlyArray<readonly [string, string, string]> = [
  [
    "commit message about tokens",
    'git commit -m "fix token parsing"',
    'git commit -m "fix token parsing"',
  ],
  ["git push", "git push origin main", "git push origin main"],
  ["git push -u", "git push -u origin main", "git push -u origin main"],
  ["ordinary export", "export PATH=/usr/bin", "export PATH=[redacted]"],
  [
    "ordinary prefix assignment",
    "NODE_ENV=production node app.js",
    "NODE_ENV=[redacted] node app.js",
  ],
  ["fish set -x", "set -x PATH /usr/bin /bin", "set -x PATH [redacted]"],
  ["PowerShell $env:", "$env:PATH = 'C:\\bin'", "$env:PATH = [redacted]"],
  ["mkdir -p", "mkdir -p build/out", "mkdir -p [redacted]"],
  ["mysql prompting -p", "mysql -u root -p app", "mysql -u root -p [redacted]"],
  ["--password-stdin", "docker login --password-stdin", "docker login --password-stdin"],
  ["--passphrase", "gpg --passphrase abc", "gpg --passphrase [redacted]"],
  ["--token-file", "tool --token-file path", "tool --token-file [redacted]"],
  ["--secret-id", "tool --secret-id=abc", "tool --secret-id=[redacted]"],
  ["plain URL", "curl https://example.com/path", "curl https://example.com/path"],
  ["short sk_ word", "echo sk_short", "echo sk_short"],
  ["assignment inside an argument", "make TARGET=x", "make TARGET=x"],
  ["PWD is not a secret", "OLDPWD=/a PWD=/b ./run", "OLDPWD=[redacted] PWD=[redacted] ./run"],
];

describe("isSecretTerminalCommand", () => {
  it.each(SECRET_CASES)("flags %s", (_rule, command) => {
    expect(isSecretTerminalCommand(command)).toBe(true);
  });

  it.each(SAFE_CASES)("does not flag %s", (_case, command) => {
    expect(isSecretTerminalCommand(command)).toBe(false);
  });

  it("gives the same answer on repeated calls", () => {
    const command = "export GITHUB_TOKEN=abc";
    expect([1, 2, 3].map(() => isSecretTerminalCommand(command))).toEqual([true, true, true]);
  });
});

describe("redactTerminalCommand", () => {
  it.each(SECRET_CASES)("redacts %s", (_rule, command, redacted) => {
    expect(redactTerminalCommand(command)).toBe(redacted);
  });

  it.each(SAFE_CASES)("redacts %s for a model", (_case, command, redacted) => {
    expect(redactTerminalCommand(command)).toBe(redacted);
  });

  it("is stable when applied twice", () => {
    const once = redactTerminalCommand("export A=1 API_TOKEN=abc && curl -u me:pw https://x.io");
    expect(redactTerminalCommand(once)).toBe(once);
  });
});

describe("cost on long lines", () => {
  it("stays linear on 1,024-byte lines built to make regexes backtrack", () => {
    const lines = [
      `export ${" ".repeat(1017)}!`,
      `a${" ".repeat(1023)}`,
      "a= ".repeat(340),
      "export -a ".repeat(100),
      `set -x ${"-a ".repeat(330)}`,
      "x".repeat(1024),
    ];
    const started = performance.now();
    for (const line of lines) {
      isSecretTerminalCommand(line);
      redactTerminalCommand(line);
    }
    // Was 60–180 ms per line with the lookbehind assignment rule.
    expect(performance.now() - started).toBeLessThan(50);
  });
});
