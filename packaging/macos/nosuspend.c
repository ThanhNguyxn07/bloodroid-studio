// The standalone Blood programs are synchronous, with no installed effect
// handlers or continuations. An attempted suspension is an invalid dispatch.
int blood_is_active_dispatch(long long prompt) { return 0; }
void *blood_yield_to_handler(void *prompt,void *handler,void *state,void *args,long long count,int aborting) { __builtin_trap(); }

// Number formatting that the Linux build takes from the Blood runtime
// archive, which is not linked here. The text matches Rust's Display:
// the shortest decimal that reads back as the same value, never an exponent.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
struct blood_str { const char *ptr; long long len; };
static struct blood_str blood_text(const char *text, size_t size) {
    char *copy = size ? malloc(size) : 0;
    if (!copy) return (struct blood_str){0, 0};
    memcpy(copy, text, size);
    return (struct blood_str){copy, (long long)size};
}
struct blood_str i64_to_string(long long value) {
    char text[24];
    return blood_text(text, (size_t)snprintf(text, sizeof text, "%lld", value));
}
struct blood_str f64_to_string(double value) {
    if (isnan(value)) return blood_text("NaN", 3);
    if (isinf(value)) return value < 0 ? blood_text("-inf", 4) : blood_text("inf", 3);
    char sci[40];
    int digits = 1;
    for (; digits < 17; digits++) {
        snprintf(sci, sizeof sci, "%.*e", digits - 1, value);
        if (strtod(sci, 0) == value) break;
    }
    snprintf(sci, sizeof sci, "%.*e", digits - 1, value);
    // sci is [-]d[.ddd]e[+-]xx. Collect the digits and place the point.
    char mantissa[20], out[400];
    int count = 0, used = 0;
    const char *at = sci;
    if (*at == '-') { out[used++] = '-'; at++; }
    for (; *at && *at != 'e'; at++) if (*at != '.') mantissa[count++] = *at;
    int exponent = atoi(at + 1);
    while (count > 1 && mantissa[count - 1] == '0') count--;
    if (exponent < 0) {
        out[used++] = '0'; out[used++] = '.';
        for (int i = -1; i > exponent; i--) out[used++] = '0';
        memcpy(out + used, mantissa, (size_t)count); used += count;
    } else {
        for (int i = 0; i <= exponent || i < count; i++) {
            if (i == exponent + 1) out[used++] = '.';
            out[used++] = i < count ? mantissa[i] : '0';
        }
    }
    return blood_text(out, (size_t)used);
}
