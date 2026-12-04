package com.brainnet.spring;

import static com.brainnet.spring.NodeProviderService.Readiness.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class NodeProviderStatusTest {
    private static final String MODEL = "qwen3:test";

    @Test
    void distinguishesDisabledConfiguredAndLocalReadiness() throws Exception {
        assertThat(provider("", "").status().status()).isEqualTo(DISABLED);
        assertThat(provider("external-key", "").status().status()).isEqualTo(CONFIGURED);

        var body = new AtomicReference<>("{\"models\":[]}");
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/tags", exchange -> {
            try (exchange) {
                byte[] json = body.get().getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, json.length);
                exchange.getResponseBody().write(json);
            }
        });
        server.start();
        var local = provider("local", "http://127.0.0.1:" + server.getAddress().getPort() + "/api/tags");
        try {
            assertThat(local.status().status()).isEqualTo(MODEL_MISSING);
            body.set("{\"models\":[{\"model\":\"qwen3:test\"}]}");
            assertThat(local.status()).isEqualTo(new NodeProviderService.ProviderStatus(READY, MODEL));
            body.set("{\"unexpected\":true}");
            assertThat(local.status().status()).isEqualTo(UNREACHABLE);
        } finally {
            server.stop(0);
        }
        assertThat(local.status().status()).isEqualTo(UNREACHABLE);
    }

    private NodeProviderService provider(String key, String statusUrl) {
        return new NodeProviderService(new ObjectMapper(), "http://127.0.0.1:1", key, MODEL, statusUrl, 2500, 2);
    }
}
