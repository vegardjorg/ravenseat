# A stand-in for another Linux machine: sshd, git, node and one normal user. See README.md in this folder.
# No login, no key and no folder of the computer that builds it is in here.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server git procps \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd

# A normal account with no password that works. Its shell is bash, as on most Linux machines.
RUN useradd --create-home --shell /bin/bash ola && usermod --password '*' ola

# VERBOSE: the log then has a line for each key that was let in and each command that was started.
RUN printf 'LogLevel VERBOSE\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' > /etc/ssh/sshd_config.d/live.conf

COPY claude /usr/local/bin/claude
# The first line of a script must not end with a carriage return, which a checkout on Windows can add.
RUN sed -i 's/\r$//' /usr/local/bin/claude && chmod 755 /usr/local/bin/claude

# Nothing listens: sshd is started for each connection with `docker exec`. The step with a port gives its own command.
CMD ["sleep", "infinity"]
