# Where the assistant runs scripts and changes code. Holds tools only: no key, no password.
FROM node:24-bookworm-slim
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl git jq python3 python3-pip python3-venv ripgrep unzip \
	&& rm -rf /var/lib/apt/lists/* \
	&& mkdir /work && chown node:node /work
USER node
WORKDIR /work
