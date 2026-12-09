# node:22.23.5-bookworm-slim, the Node the runner image and CI use (engines.node >=22.17)
FROM node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# Set the working directory inside the container
WORKDIR /usr/src/app

# Copy all files from the current directory to the working directory in the container
COPY . .

RUN yarn