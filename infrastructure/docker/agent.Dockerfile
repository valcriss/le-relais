FROM golang:1.24.7-alpine AS build
ARG VERSION=0.0.0-dev
WORKDIR /src
COPY apps/agent/go.mod ./
RUN go mod download
COPY apps/agent ./
RUN CGO_ENABLED=0 go build -trimpath \
    -ldflags "-s -w -X github.com/valcriss/le-relais/apps/agent/internal/version.Version=${VERSION}" \
    -o /out/relais-agent ./cmd/agent

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/relais-agent /relais-agent
USER nonroot
HEALTHCHECK --interval=30s --timeout=3s CMD ["/relais-agent", "healthcheck"]
ENTRYPOINT ["/relais-agent"]
