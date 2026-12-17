import { expect, test } from "bun:test"
import { chmod, writeFile } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"

const root = path.resolve(import.meta.dirname, "../../..")
const posix = test.skipIf(process.platform === "win32")

// The installer requires Bash; native Windows installations need Git Bash.
posix("install-fork creates an independent opencodefork command", async () => {
  await using home = await tmpdir("opencode-fork-install-")
  const binary = path.join(home.path, "opencode")
  await writeFile(binary, "#!/bin/sh\nprintf 'fork-test\\n'\n")
  await chmod(binary, 0o755)

  const installed = Bun.spawnSync({
    cmd: [path.join(root, "install-fork"), "--binary", binary, "--no-modify-path"],
    cwd: root,
    env: { ...process.env, HOME: home.path },
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(installed.stderr.toString()).toBe("")
  expect(installed.exitCode).toBe(0)

  const bin = path.join(home.path, ".opencode", "bin")
  const command = Bun.spawnSync({
    cmd: ["opencodefork"],
    cwd: home.path,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(command.stderr.toString()).toBe("")
  expect(command.exitCode).toBe(0)
  expect(command.stdout.toString()).toBe("fork-test\n")
  expect(await Bun.file(path.join(bin, "opencode")).exists()).toBe(false)
  expect(await Bun.file(path.join(bin, "opencode2")).exists()).toBe(false)
})
