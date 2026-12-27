# A Linux machine in a container, for the plugin `machines`

The nearest thing to another machine on one computer: a real SSH server, git, node and a normal user named `ola`. The client is the
stand-in script `claude` in this folder: it calls no model, has no login, and does the steps in its mission (they are listed at the top of the
file). What was tried with it, and what it cannot show: `docs/reports/MACH-LIVE-1.md`.

Never copy a login into it, mount a folder of yours, or give it the Docker socket.

## 1. Is Docker there?

```bash
docker version
```

It must show a `Server` part. If it does not, start Docker first and stop here until it does.

## 2. Build and start

```bash
docker build -t ravenseat-machines-live tools/machines-live
docker run -d --init --network none ravenseat-machines-live
```

The second line prints the container's id. Keep it: every step below uses it. The build needs the internet, the container has no network:

```bash
docker inspect -f {{.HostConfig.NetworkMode}} <id>
```

It must say `none`.

For a full disk, add `--tmpfs /home/ola:size=24m,uid=1001,gid=1001,mode=755` to `docker run`.

## 3. Connect

Nothing listens in the container. ssh starts the server for each connection, with this line at the end of the config the plugin makes:

```
  ProxyCommand docker exec -i <id> //usr/sbin/sshd -i -E //var/log/sshd.log
```

The double slash keeps Git Bash on Windows from changing the path. On other systems it does no harm.

`add` makes that config and uses it at once, so for a new machine it is called from a small script. `start` is what it starts ssh with:

```js
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { add } from '<repo>/plugin/docs/queue/hooks-examples/machines/setup.mjs';

const LINE = '  ProxyCommand docker exec -i <id> //usr/sbin/sshd -i -E //var/log/sshd.log\n';
const start = (program, args, o) => {
  const at = args.indexOf('-F');
  if (program === 'ssh' && at >= 0 && !fs.readFileSync(args[at + 1], 'utf8').includes('ProxyCommand')) fs.appendFileSync(args[at + 1], LINE);
  return spawn(program, args, o);
};
await add(['box', 'ola@box.invalid'], { home: '<a temporary folder>', start });
```

The call of `add` without `-F` is the user's own SSH sign-in. It fails here, and `add` prints the line to paste. Put that line in with
`docker exec -u ola -e HOME=/home/ola <id> bash -c "<the line>"`.

After that the config has the line, and the other commands work as they are: `node index.mjs status`, `stop`, `sync`, `remove`. Set `HOME` and
`USERPROFILE` to the temporary folder, `RAVENSEAT_CLI` to this repo's `queue.mjs`, and `QUEUE_ROOT` and `QUEUE_FOLDER` to a temporary project
and queue. Never use this repo's own queue.

What reached the server: `docker exec <id> cat /var/log/sshd.log`. A call that got in has `Accepted publickey` and `Starting session`.

## 4. A real TCP connection

Its own container, with a port on this computer only. This one has a route to the internet:

```bash
docker run -d --init -p 127.0.0.1:52022:22 ravenseat-machines-live //usr/sbin/sshd -D -E //var/log/sshd.log
```

The line in the config is then `  Port 52022`, and the machine is `ola@127.0.0.1`.

## 5. Remove it

Only the container you made, by its id. It also works when a step stopped in the middle:

```bash
docker rm -f <id>
```

Lost the id? `docker ps -a --filter ancestor=ravenseat-machines-live` lists the containers from this image, and no others. The image goes with
`docker rmi ravenseat-machines-live`.
