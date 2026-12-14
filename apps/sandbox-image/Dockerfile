# Sandbox image: whatever generated code may run against.
# Kept deliberately small; add language runtimes here, not to the app image.
FROM python:3.12-alpine

# A non-root user is also enforced by the runner (--user 65534:65534).
RUN adduser -D -u 65534 sandbox 2>/dev/null || true
WORKDIR /work
USER 65534:65534
