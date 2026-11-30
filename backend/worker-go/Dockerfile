FROM golang:1.27-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/podpond-worker ./cmd/worker

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build --chown=nonroot:nonroot /out/podpond-worker /podpond-worker
COPY --from=build /go/pkg/mod/github.com/!autumn-27/norma@v0.4.4/LICENSE /licenses/norma-LICENSE
USER nonroot:nonroot
EXPOSE 8081
ENTRYPOINT ["/podpond-worker"]
