// Inkwell talks to this one-model process using length-prefixed data on
// stdin/stdout. No HTTP server, filesystem access to projects, or chat model.
#include "llama.h"
#include "ggml-backend.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

static constexpr int DIM = 1024;
static constexpr int LIMIT = 2048;

static bool read_exact(void *buf, size_t n) {
    return std::fread(buf, 1, n, stdin) == n;
}
static void send_count(int32_t n) {
    std::fwrite(&n, 4, 1, stdout);
    std::fflush(stdout);
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    int threads = std::clamp(atoi(argv[2]), 1, 4);
    llama_backend_init();
    auto *gpu = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
    // This build registers only Metal and CPU. Newer ggml calls the device MTL0.
    const bool metal = gpu && (strstr(ggml_backend_dev_name(gpu), "Metal") ||
                               strstr(ggml_backend_dev_name(gpu), "MTL"));
    auto mp = llama_model_default_params();
    mp.n_gpu_layers = metal ? 99 : 0;
    mp.load_mode = LLAMA_LOAD_MODE_MMAP;
    llama_model *model = llama_model_load_from_file(argv[1], mp);
    if (!model || llama_model_n_embd_out(model) != DIM) return 3;
    const auto *vocab = llama_model_get_vocab(model);
    auto cp = llama_context_default_params();
    cp.n_threads = cp.n_threads_batch = threads;
    cp.n_ctx = cp.n_batch = cp.n_ubatch = LIMIT;
    cp.n_seq_max = 1;
    cp.embeddings = true;
    cp.pooling_type = LLAMA_POOLING_TYPE_LAST;
    cp.no_perf = true;
    auto *ctx = llama_init_from_model(model, cp);
    if (!ctx) return 4;
    auto *batch = llama_batch_ext_init(ctx);
    if (!batch) return 5;
    std::fprintf(stdout, "ready %s %d\n", metal ? "Metal" : "CPU", DIM);
    std::fflush(stdout);
    int32_t size;
    while (read_exact(&size, sizeof(size))) {
        if (size == 0 || size == INT32_MIN || abs(size) > 512000) break;
        const bool count_only = size < 0;
        std::string text(abs(size), '\0');
        if (!read_exact(text.data(), text.size())) break;
        std::vector<llama_token> tokens(text.size() + 8);
        // Use the model's own GGUF tokenizer. Treat markup inside fiction as ordinary text.
        int n = llama_tokenize(vocab, text.data(), (int)text.size(), tokens.data(), (int)tokens.size(), true, false);
        if (n < 1) { send_count(-1); continue; }
        const auto eos = llama_vocab_eos(vocab);
        if (eos >= 0 && tokens[n-1] != eos && tokens[n-1] != llama_vocab_sep(vocab)) tokens[n++] = eos;
        if (count_only) { send_count(n); continue; }
        if (n > LIMIT) { send_count(-n); continue; }
        llama_memory_clear(llama_get_memory(ctx), false);
        llama_batch_ext_clear(batch);
        for (int i = 0; i < n; ++i) {
            const int32_t idx = llama_batch_ext_add_token(batch, 0, tokens[i]);
            llama_pos pos = i;
            if (idx < 0 || !llama_batch_ext_set_pos(batch, idx, &pos)) return 6;
            if (!llama_batch_ext_set_output_embd(batch, idx, true)) return 7;
        }
        if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) { send_count(-1); continue; }
        const float *v = llama_get_embeddings_seq(ctx, 0);
        if (!v) { send_count(-1); continue; }
        double sum = 0.0;
        for (int i = 0; i < DIM; i++) sum += static_cast<double>(v[i]) * v[i];
        if (!(sum > 0) || !std::isfinite(sum)) { send_count(-1); continue; }
        float norm[DIM];
        const double scale = 1.0/std::sqrt(sum);
        for (int i = 0; i < DIM; i++) norm[i] = static_cast<float>(v[i] * scale);
        std::fwrite(&n, 4, 1, stdout);
        std::fwrite(norm, sizeof(float), DIM, stdout);
        std::fflush(stdout);
    }
    llama_batch_ext_free(batch);
    llama_free(ctx);
    llama_model_free(model);
    llama_backend_free();
    return 0;
}
