/* Satvam water dispenser - Neoway N58 OpenCPU firmware.
 *
 * Based on the TrackBot Gateway N58 firmware (D:\TRACKBOT_GW, CT_Zinco_MQTT_V1.0 v0.2.2):
 * the Modbus gateway and the HTTPS POST client were removed; last will, retained publish,
 * an offline publish queue and NTP time for the ESP32 were added.
 *
 * The N58 owns LTE + MQTT but holds no settings of its own: the ESP32 delivers the MQTT
 * configuration over UART2 @ 115200 8N1 ($-delimited dialect) in a handshake that runs after
 * every boot of either side. MQTT stays idle until the configuration has arrived.
 * Protocol: docs/ARCHITECTURE.md section 9.
 *
 * Boot: UART -> handshake (parallel) + SIM -> PDP -> NTP + config received -> MQTT start.
 *
 * --- UART dialect (ESP32 <-> N58) --------------------------------------------
 *   Handshake / configuration:
 *     both:      $hello${"role":"esp|n58","proto":1,"boot":N,"fw":".."}$  $hello_ack${..}$
 *     N58->ESP   $cfg_req${"boot":N,"need":["mqtt"]}$  $cfg_ack${"part":"mqtt","ok":true}$
 *                $hs_ready${"boot":N,"peer_boot":M}$
 *     ESP->N58   $cfg_mqtt${<mqtt settings, incl. will_topic / will_payload / will_retain>}$
 *   ESP -> N58:
 *     $config_mqtt_data${"topic":"<suffix>","retain":false,"payload":{...}}$
 *       publish to publish_prefix + "/" + suffix (or "abs":true -> full topic). Put "retain"
 *       and "abs" before "payload". While MQTT is down the message is queued (10 max).
 *     $query_mqtt_status$
 *     $n58_reboot$
 *   N58 -> ESP:
 *     $modem_ready$  (legacy, sent once at start; superseded by $hello$)
 *     MQTT connected / MQTT Sub ok / MQTT not connected / DATA CALL CONNECTED / ...
 *     $mqtt_down${"topic":"...","payload":...}$
 *     $sig${"csq":N}$                     signal, every 10 s and on change
 *     $time${"epoch":N}$                  UTC seconds from NTP, after sync and every 10 min
 */
#include "nwy_osi_api.h"
#include "nwy_config.h"
#include "nwy_sim.h"
#include "nwy_vir_at.h"
#include "osi_log.h"
#include "stdlib.h"
#include "stdarg.h"
#include "string.h"
#include "stdio.h"
#include "nwy_data.h"
#include "nwy_usb_serial.h"
#include "nwy_uart.h"
#include "nwy_pm.h"
#include "nwy_network.h"
#include "nwy_file.h"
#include "nwy_http.h" /* nwy_updatetime_ntp */
#include "nwy_mqtt.h"
#include "mqtt_api.h"
#include "MQTTClient.h"

extern int vsnprintf(char *, size_t, const char *, va_list);

#define APP_VERSION_STR "0.1.0"
#define N58_POWER_OFF_RESET 2
#define STM_UART NWY_NAME_UART2 /* module UART2 pins 69/70 <-> ESP GPIO25/26 */
#define STM_UART_BAUD 115200
#define DEFAULT_APN "airtelgprs.com" /* TODO: set for the SIM used in the machine */
#define MQTT_SUBS_MAX 4
#define NWY_EXT_SIO_RX_MAX (2 * 1024)
#define NWY_EXT_SIO_PER_LEN 1024
#define MQTT_RECONNECT_DELAY_MS 5000

/* ----------------------------- globals ------------------------------------ */

char APP_VERSION[10] = APP_VERSION_STR;
char APP_BUILD_TIME[65] = {0};
char version[70] = {0};

nwy_osiThread_t *g_app_thread = NULL;
nwy_osiThread_t *nwy_paho_task_id = NULL;
nwy_osiThread_t *modem_link_thread = NULL;
static nwy_osiMutex_t *echo_mutex = NULL;
static nwy_osiMutex_t *mqtt_mutex = NULL;
static nwy_osiMutex_t *uart_tx_mutex = NULL; /* serialises writes to the ESP UART */
static nwy_osiMutex_t *q_mutex = NULL;       /* protects the offline publish queue */
static nwy_osiMutex_t *cfg_mutex = NULL;     /* protects configuration + handshake state */

int STM_UART_flag = 0;
static int ppp_state[10] = {0};
int hndl;
bool network_data_ready = false;
static volatile bool s_n58_reboot_pending = false;
static bool mqtt_config_ok = false;
static bool mqtt_subscribed = false;
static int mqtt_ssl_mode = 0;
static int mqtt_qos = 1;
static int mqtt_keepalive = 60;

char ct_mqtt_url[128] = {0};
uint32_t ct_mqtt_port = 0;
char ct_mqtt_username[128] = {0};
char ct_mqtt_password[128] = {0};
char ct_mqtt_device_id[128] = {0};
char ct_mqtt_req_topic[128] = {0}; /* publish_prefix */
char ct_mqtt_subs[MQTT_SUBS_MAX][PAHO_TOPIC_LEN_MAX + 1];
int ct_mqtt_subs_count = 0;
/* Last will, sent by the broker when the connection drops (for example {"online":false} retained) */
static char ct_will_topic[PAHO_TOPIC_LEN_MAX + 1] = {0};
#define WILL_PAYLOAD_MAX 128
static char ct_will_payload[WILL_PAYLOAD_MAX + 1] = {0};
static bool ct_will_retain = true;


nwy_paho_mqtt_at_param_type paho_mqtt_at_param = {0};
unsigned char *g_nwy_paho_readbuf = NULL;
unsigned char *g_nwy_paho_writebuf = NULL;
static Network paho_network_s;
MQTTPacket_connectData data = MQTTPacket_connectData_initializer;
MQTTClient paho_mqtt_client;
MQTTMessage pubmsg = {0};

char nwy_ext_sio_recv_buff[NWY_EXT_SIO_RX_MAX + 1] = {0};
static int nwy_ext_sio_len = 0;
static uint8 nwy_update_flag = 0;
static char uart_buff[PAHO_MSG_LEN_MAX + 512];
uint8_t csq_val = 99;


/* ----------------------------- forward decls ------------------------------ */

void nwy_ext_echo(char *fmt, ...);
void nwy_uart_printf(const char *format, ...);
static void nwy_uart_send_raw(const char *buf, size_t len);
void uart_config(void);
void sim_check(void);
void network_check(void);
void data_enable(void);
int nwy_ext_check_data_connect(void);
void nwy_data_cb_fun(int handle, nwy_data_call_state_t ind_state);
static void cfg_service(void);
static int ct_MQTT_connect(void);
static void ct_subscribe(void);
static int ct_publish(const char *topic, const char *payload, size_t payload_len, bool retain); /* 0 ok, -1 not sent */
static void q_push(const char *topic, const char *payload, size_t len, bool retain);
static void q_flush(void);
static void ntp_task_init(void);
static void request_ntp_sync(void);
static void messageArrived(MessageData *md);
static void mqtt_transport_reset(void);
static nwy_osiThread_t *nwy_paho_yeild_task_init(void);
static void modem_link_task_init(void);
static void hs_task_init(void);

/* ----------------------------- USB / UART I/O ----------------------------- */

void nwy_ext_echo(char *fmt, ...)
{
    static char echo_str[NWY_EXT_SIO_RX_MAX];
    va_list a;
    int i, size;

    if (NULL == echo_mutex)
        echo_mutex = nwy_create_mutex();
    if (NULL == echo_mutex)
        return;
    nwy_lock_mutex(echo_mutex, 0);
    va_start(a, fmt);
    vsnprintf(echo_str, NWY_EXT_SIO_RX_MAX, fmt, a);
    va_end(a);
    size = (int)strlen(echo_str);
    i = 0;
    while (1)
    {
        int tx_size = nwy_usb_serial_send(echo_str + i, size - i);
        if (tx_size <= 0)
            break;
        i += tx_size;
        if (i < size)
            nwy_sleep(10);
        else
            break;
    }
    nwy_unlock_mutex(echo_mutex);
}

/* Several threads write to the ESP (UART RX callback, MQTT yield, gateway task), so a
 * frame must go out in one piece. */
static void uart_tx_locked(const char *buf, int len)
{
    if (STM_UART_flag == 0)
        return;
    if (uart_tx_mutex)
        nwy_lock_mutex(uart_tx_mutex, 0);
    nwy_uart_send_data(STM_UART_flag, (uint8_t *)buf, len);
    if (uart_tx_mutex)
        nwy_unlock_mutex(uart_tx_mutex);
}

void nwy_uart_printf(const char *format, ...)
{
    char send_buf[512] = "\r\n";
    va_list ap;
    size_t size = 2;
    va_start(ap, format);
    size += vsnprintf(send_buf + size, sizeof(send_buf) - size, format, ap);
    va_end(ap);
    if (size > sizeof(send_buf))
        size = sizeof(send_buf);
    uart_tx_locked(send_buf, (int)size);
}

static void nwy_uart_send_raw(const char *buf, size_t len)
{
    /* Sized for the largest N58->ESP frame: a 512-byte MQTT payload wrapped in JSON */
    static char send_buf[PAHO_MSG_LEN_MAX * 2 + PAHO_TOPIC_LEN_MAX + 128 + 2];
    if (len > sizeof(send_buf) - 2)
    {
        nwy_ext_echo("\r\nUART raw truncated len=%u max=%u",
                     (unsigned)len, (unsigned)(sizeof(send_buf) - 2));
        len = sizeof(send_buf) - 2;
    }
    send_buf[0] = '\r';
    send_buf[1] = '\n';
    memcpy(send_buf + 2, buf, len);
    uart_tx_locked(send_buf, (int)(len + 2));
}

void nwy_boot_causes_test(void)
{
    uint32_t causes = nwy_get_boot_causes();
    char string_buf[192];
    int idx = 0;

    memset(string_buf, 0, sizeof(string_buf));
    idx = snprintf(string_buf, sizeof(string_buf), "raw=0x%02x", (unsigned)causes);
    if (idx < 0)
        idx = 0;
    if (causes == NWY_BOOTCAUSE_UNKNOWN)
        snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " UNKNOWN");
    else
    {
        if (causes & NWY_BOOTCAUSE_PWRKEY)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " PWRKEY");
        if (causes & NWY_BOOTCAUSE_PIN_RESET)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " PIN_RESET");
        if (causes & NWY_BOOTCAUSE_ALARM)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " ALARM");
        if (causes & NWY_BOOTCAUSE_CHARGE)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " CHARGE");
        if (causes & NWY_BOOTCAUSE_WDG)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " WDG");
        if (causes & NWY_BOOTCAUSE_PIN_WAKEUP)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " PIN_WAKEUP");
        if (causes & NWY_BOOTCAUSE_PSM_WAKEUP)
            idx += snprintf(string_buf + idx, sizeof(string_buf) - (size_t)idx, " PSM_WAKEUP");
    }
    nwy_ext_echo("\r\n[BOOT] cause %s", string_buf);
    if (STM_UART_flag != 0)
        nwy_uart_printf("[BOOT] cause %s", string_buf);
}

static void nwy_pull_out_sim(void)
{
    nwy_ext_echo("\r\nSIM pulled out");
}

void nwy_ext_gprs_disconnect_cb(char *data_str)
{
    nwy_ext_echo("\r\nGPRS DISCONNECTION %s", data_str);
}

void nwy_ext_init_unsol_reg(void)
{
    nwy_sdk_at_unsolicited_cb_reg("+EUSIM", nwy_pull_out_sim);
    nwy_sdk_at_unsolicited_cb_reg("GPRS DISCONNECTION", nwy_ext_gprs_disconnect_cb);
}

/* Minimal USB RX CB (debug console only; no FOTA in Phase 5). */
void nwy_ext_sio_data_cb(const char *data_in, uint32 length)
{
    (void)data_in;
    (void)length;
}

/* ----------------------------- SIM / network / PDP ------------------------ */

void sim_check(void)
{
    nwy_sim_result_type sim = {0};
    nwy_sim_result_type imei = {0};
    nwy_sim_status sim_status;

    nwy_set_sim_detect_trigger_mode(1);
    sim_status = nwy_sim_get_card_status();

    switch (sim_status)
    {
    case NWY_SIM_STATUS_READY:
        memset(&sim, 0, sizeof(sim));
        nwy_sim_get_iccid(&sim);
        nwy_sim_get_imsi(&sim);
        nwy_sim_get_imei(&imei);
        nwy_ext_echo("\r\n iccid:%s, imsi:%s, imei:%s", sim.iccid, sim.imsi, imei.nImei);
        nwy_ext_echo("\r\n SIM card ready");
        network_check();
        break;
    case NWY_SIM_STATUS_NOT_INSERT:
        nwy_ext_echo("\r\n SIM card not inserted, please insert and restart");
        break;
    case NWY_SIM_STATUS_PIN1:
        nwy_ext_echo("\r\n SIM card locked (PIN)");
        break;
    case NWY_SIM_STATUS_PUK1:
        nwy_ext_echo("\r\n SIM card locked (PUK)");
        break;
    case NWY_SIM_STATUS_BUSY:
        nwy_ext_echo("\r\n SIM card busy");
        break;
    default:
        break;
    }
}

void nwy_data_cb_fun(int handle, nwy_data_call_state_t ind_state)
{
    OSI_LOGI(0, "=DATA= hndl=%d,ind_state=%d", handle, ind_state);
    if (handle > 0 && handle <= 8)
        ppp_state[handle - 1] = ind_state;

    if (ind_state == NWY_DATA_CALL_CONNECTED)
    {
        network_data_ready = true;
        nwy_ext_echo("\r\nData call connected");
        nwy_uart_printf("DATA CALL CONNECTED");
        request_ntp_sync(); /* ntp_task waits for the IP address itself */
    }
    else
    {
        network_data_ready = false;
        nwy_ext_echo("\r\nData call disconnected");
        nwy_uart_printf("DATA CALL DISCONNECTED");
        if (nwy_data_stop_call(handle) == NWY_RES_OK)
        {
            data_enable();
            network_check();
        }
    }
}

int nwy_ext_check_data_connect(void)
{
    int i;
    for (i = 0; i < NWY_DATA_CALL_MAX_NUM; i++)
    {
        if (ppp_state[i] == NWY_DATA_CALL_CONNECTED)
            return 1;
    }
    return 0;
}

void data_enable(void)
{
    int ret;
    nwy_data_profile_info_t profile_info;
    nwy_data_start_call_v02_t param_t;
    nwy_data_addr_t_info addr_info;
    int len = 0;
    int profile_id = 1;

    nwy_sleep(500);
    hndl = nwy_data_get_srv_handle(nwy_data_cb_fun);

    memset(&profile_info, 0, sizeof(profile_info));
    profile_info.auth_proto = 0;
    profile_info.pdp_type = 1;
    memcpy(profile_info.apn, DEFAULT_APN, strlen(DEFAULT_APN));

    ret = nwy_data_set_profile(profile_id, NWY_DATA_PROFILE_3GPP, &profile_info);
    if (ret != NWY_RES_OK)
        nwy_ext_echo("\r\nSet profile fail <%d>", ret);
    else
        nwy_ext_echo("\r\nSet profile %d ok (apn=%s)", profile_id, DEFAULT_APN);

    memset(&param_t, 0, sizeof(param_t));
    param_t.profile_idx = 1;
    param_t.is_auto_recon = 1;
    param_t.auto_re_max = 0;
    param_t.auto_interval_ms = 100;
    ret = nwy_data_start_call(hndl, &param_t);
    if (ret != NWY_RES_OK)
        nwy_ext_echo("\r\nStart data call fail <%d>", ret);
    else
        nwy_ext_echo("\r\nData call activated...");

    nwy_sleep(2000);
    memset(&addr_info, 0, sizeof(addr_info));
    ret = nwy_data_get_ip_addr(hndl, &addr_info, &len);
    if (ret == NWY_RES_OK)
        nwy_ext_echo("\r\nIP address: %s", nwy_ip4addr_ntoa(&addr_info.iface_addr_s.ip_addr));
    else
        nwy_ext_echo("\r\nGet IP fail <%d>", ret);
}

void network_check(void)
{
    nwy_nw_regs_info_type_t reg_info = {0};
    nwy_nw_operator_name_t opt_name = {0};
    int lac = 0, cid = 0;

    memset(&reg_info, 0, sizeof(reg_info));
    if (NWY_RES_OK != nwy_nw_get_register_info(&reg_info))
        return;

    if (reg_info.data_regs_valid == 1)
    {
        nwy_ext_echo("\r\nNetwork Data Reg state: %d roam: %d",
                     reg_info.data_regs.regs_state, reg_info.data_regs.roam_state);
    }
    if (reg_info.voice_regs.regs_state != NWY_NW_SERVICE_NONE)
    {
        memset(&opt_name, 0, sizeof(opt_name));
        if (NWY_SUCCESS == nwy_nw_get_operator_name(&opt_name))
        {
            nwy_ext_echo("\r\nOperator: %s MCC/MNC %s %s",
                         (char *)opt_name.long_eons, opt_name.mcc, opt_name.mnc);
        }
    }

    while ((csq_val <= 12) || (csq_val == 99))
    {
        nwy_nw_get_signal_csq(&csq_val);
        nwy_ext_echo("\r\nCSQ is %d", csq_val);
        nwy_sleep(1000);
    }
    nwy_sim_get_lacid(&lac, &cid);
    nwy_ext_echo("\r\nLAC: %X, CELL_ID: %X", lac, cid);
    data_enable();
}

/* ----------------------------- NTP time ---------------------------------
 *
 * Taken from the WattSwap N58 reference (TRACKBOT_GW/N58/reference/src/main.c). The ESP32 needs
 * UTC to check the expiry of dispense commands, and operator network time (NITZ) is not reliable.
 *
 * nwy_updatetime_ntp() can block for up to NTP_TIMEOUT_S and may answer UPDATING while an
 * earlier call is still draining, so it runs on its own thread, one attempt at a time, and can
 * never stall MQTT. A successful sync sets the module clock to UTC; hs_task then reads that clock
 * and sends $time${"epoch":N}$ to the ESP. The sync repeats every NTP_RESYNC_MS.
 */
#define NTP_TIMEOUT_S 10
#define NTP_RETRY_DELAY_MS 5000
#define NTP_IP_WAIT_MS 15000
#define NTP_IP_POLL_MS 500
#define NTP_RESYNC_MS (6LL * 60 * 60 * 1000)   /* 6 h */
#define NTP_FAIL_RETRY_MS (60LL * 1000)        /* all servers failed: try again after 1 min */
#define TIME_PUSH_PERIOD_MS (10LL * 60 * 1000) /* 10 min */
static const char *const NTP_SERVERS[] = {
    "in.pool.ntp.org",   /* India pool */
    "time.nplindia.org", /* NPL India */
    "asia.pool.ntp.org", /* Asia pool */
    "time.google.com",   /* Google public NTP */
    "pool.ntp.org",      /* global fallback */
};
#define NTP_SERVER_COUNT ((int)(sizeof(NTP_SERVERS) / sizeof(NTP_SERVERS[0])))

static nwy_osiThread_t *ntp_thread = NULL;
static volatile bool ntp_sync_requested = false;
static volatile bool ntp_synced = false; /* the module clock holds UTC from NTP */
static volatile bool ntp_cb_done = false;
static volatile bool ntp_cb_ok = false;
static volatile int ntp_cb_err = 0;
static nwy_time_t ntp_cb_time;
static volatile bool time_push_due = false; /* send $time$ to the ESP soon (set by hs_on_cfg_part / ntp_task) */

static void request_ntp_sync(void)
{
    ntp_sync_requested = true; /* ntp_task does the (possibly blocking) work */
}

static const char *ntp_err_str(int err)
{
    switch (err)
    {
    case NWY_UPDATETIME_SDK_SUCCESS: return "SUCCESS";
    case NWY_UPDATETIME_IP_SDK_ERR: return "IP_ERR";
    case NWY_UPDATETIME_SDK_UPDATING: return "UPDATING";
    case NWY_UPDATETIME_SEND_SDK_ERR: return "SEND_ERR";
    case NWY_UPDATETIME_SELECT_SDK_ERR: return "SELECT_ERR";
    case NWY_UPDATETIME_RECV_SDK_TIMEOUT: return "RECV_TIMEOUT";
    case NWY_UPDATETIME_RECV_SDK_ERR: return "RECV_ERR";
    case -1: return "CB_TIMEOUT";
    default: return "UNKNOWN";
    }
}

/* Waits until the data call has a readable IPv4 address (CONNECTED alone is not enough). */
static bool ntp_wait_for_ip(void)
{
    int waited = 0;
    while (waited < NTP_IP_WAIT_MS)
    {
        if (hndl > 0 && nwy_ext_check_data_connect())
        {
            int len = 0;
            nwy_data_addr_t_info addr_info;
            memset(&addr_info, 0, sizeof(addr_info));
            if (nwy_data_get_ip_addr(hndl, &addr_info, &len) == NWY_RES_OK)
            {
                const char *ip = nwy_ip4addr_ntoa(&addr_info.iface_addr_s.ip_addr);
                if (ip && ip[0] && strcmp(ip, "0.0.0.0") != 0)
                    return true;
            }
        }
        nwy_sleep(NTP_IP_POLL_MS);
        waited += NTP_IP_POLL_MS;
    }
    nwy_ext_echo("\r\nNTP: no IP address after %d ms, trying anyway", NTP_IP_WAIT_MS);
    return false;
}

static void ntp_time_update_cb(void *handle, nwy_updatetime_errid err_code, nwy_time_t *time_out)
{
    (void)handle;
    if (err_code == NWY_UPDATETIME_SDK_SUCCESS && time_out != NULL)
    {
        nwy_set_time(time_out, 0); /* module clock = UTC */
        ntp_cb_time = *time_out;
        ntp_cb_ok = true;
    }
    else
    {
        ntp_cb_ok = false;
        ntp_cb_err = (int)err_code;
    }
    ntp_cb_done = true;
}

/* Days since 1970-01-01 for a civil date (proleptic Gregorian). */
static int32_t days_from_civil(int y, int m, int d)
{
    int32_t era, yoe, doy, doe;
    y -= m <= 2;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = y - era * 400;
    doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}

/* Sends $time${"epoch":N}$ from the module clock. False (nothing sent) until NTP has synced. */
static bool time_push_to_esp(void)
{
    nwy_time_t t;
    char tz = 0;
    int year;
    uint32_t epoch;

    if (!ntp_synced)
        return false;
    memset(&t, 0, sizeof(t));
    if (nwy_get_time(&t, &tz) != 0 && t.mon == 0)
        return false;
    /* the SDK returns an absolute year although its header documents an offset from 2000 */
    year = t.year < 1000 ? 2000 + t.year : t.year;
    if (year < 2024 || t.mon < 1 || t.mon > 12 || t.day < 1 || t.day > 31)
        return false;
    epoch = (uint32_t)days_from_civil(year, t.mon, t.day) * 86400u + (uint32_t)t.hour * 3600u +
            (uint32_t)t.min * 60u + (uint32_t)t.sec;
    nwy_uart_printf("$time${\"epoch\":%lu}$", (unsigned long)epoch);
    nwy_ext_echo("\r\n[TIME] sent to ESP: %04d-%02d-%02d %02d:%02d:%02d UTC (%lu)", year, t.mon, t.day,
                 t.hour, t.min, t.sec, (unsigned long)epoch);
    return true;
}

static void ntp_task(void *param)
{
    int64 next_auto = 0; /* 0 = no automatic resync planned */
    (void)param;

    while (1)
    {
        int64 now = nwy_get_up_time_us_int64() / 1000;
        if (next_auto != 0 && now >= next_auto && network_data_ready)
            ntp_sync_requested = true;

        if (ntp_sync_requested)
        {
            int server_i;
            bool succeeded = false;
            ntp_sync_requested = false;

            (void)ntp_wait_for_ip();

            for (server_i = 0; server_i < NTP_SERVER_COUNT && !succeeded; server_i++)
            {
                const char *host = NTP_SERVERS[server_i];
                int updating_retries = 0;
                int ret;
                int waited_ms = 0;
                int wait_limit_ms = NTP_TIMEOUT_S * 1000 + 3000;
                if (server_i > 0)
                    nwy_sleep(NTP_RETRY_DELAY_MS);
                nwy_ext_echo("\r\nNTP try %d/%d server=%s", server_i + 1, NTP_SERVER_COUNT, host);

            retry_same_server:
                ntp_cb_done = false;
                ntp_cb_ok = false;
                ntp_cb_err = 0;
                ret = nwy_updatetime_ntp((char *)host, NTP_TIMEOUT_S, "E0", 0, ntp_time_update_cb); /* E0 = UTC */
                if (ret == (int)NWY_UPDATETIME_SDK_UPDATING && updating_retries < 2)
                {
                    updating_retries++;
                    nwy_sleep(NTP_RETRY_DELAY_MS);
                    goto retry_same_server;
                }
                while (!ntp_cb_done && waited_ms < wait_limit_ms)
                {
                    nwy_sleep(200);
                    waited_ms += 200;
                }

                if (ntp_cb_done && ntp_cb_ok)
                {
                    nwy_ext_echo("\r\nNTP sync ok via %s", host);
                    ntp_synced = true;
                    time_push_due = true;
                    succeeded = true;
                }
                else
                {
                    int err = ntp_cb_done ? ntp_cb_err : -1;
                    nwy_ext_echo("\r\nNTP sync failed server=%s err=%d (%s) call_ret=%d (%s)", host, err,
                                 ntp_err_str(err), ret, ntp_err_str(ret));
                }
            }
            now = nwy_get_up_time_us_int64() / 1000;
            next_auto = now + (succeeded ? NTP_RESYNC_MS : NTP_FAIL_RETRY_MS);
        }
        nwy_sleep(500);
    }
}

static void ntp_task_init(void)
{
    if (ntp_thread == NULL)
        ntp_thread = nwy_create_thread("ntp_task", ntp_task, NULL, NWY_OSI_PRIORITY_NORMAL, 1024 * 3, 4);
}

/* ----------------------------- JSON helpers --------------------------------- */

static const char *json_skip_ws(const char *p)
{
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')
        p++;
    return p;
}

static const char *json_find_value(const char *json, const char *key)
{
    char pattern[40];
    const char *p;
    snprintf(pattern, sizeof(pattern), "\"%s\"", key);
    p = strstr(json, pattern);
    if (!p)
        return NULL;
    p = strchr(p + strlen(pattern), ':');
    if (!p)
        return NULL;
    return json_skip_ws(p + 1);
}

static bool json_extract_string(const char *json, const char *key, char *out, size_t out_size)
{
    const char *p = json_find_value(json, key);
    size_t i = 0;
    if (!p || *p != '"')
        return false;
    p++;
    while (*p && *p != '"' && i + 1 < out_size)
    {
        if (*p == '\\' && *(p + 1))
            p++;
        out[i++] = *p++;
    }
    out[i] = '\0';
    return *p == '"';
}

static bool json_extract_raw_value(const char *json, const char *key, const char **start, size_t *len)
{
    const char *p = json_find_value(json, key);
    if (!p)
        return false;

    if (*p == '{' || *p == '[')
    {
        char open = *p, close = (open == '{') ? '}' : ']';
        int depth = 0;
        bool in_str = false;
        const char *q = p;
        for (; *q; q++)
        {
            if (in_str)
            {
                if (*q == '\\' && *(q + 1))
                {
                    q++;
                    continue;
                }
                if (*q == '"')
                    in_str = false;
                continue;
            }
            if (*q == '"')
            {
                in_str = true;
                continue;
            }
            if (*q == open)
                depth++;
            else if (*q == close)
            {
                depth--;
                if (depth == 0)
                {
                    q++;
                    break;
                }
            }
        }
        if (depth != 0)
            return false;
        *start = p;
        *len = (size_t)(q - p);
        return true;
    }

    if (*p == '"')
    {
        const char *q = p + 1;
        while (*q && *q != '"')
        {
            if (*q == '\\' && *(q + 1))
                q++;
            q++;
        }
        if (*q != '"')
            return false;
        q++;
        *start = p;
        *len = (size_t)(q - p);
        return true;
    }

    {
        const char *q = p;
        while (*q && *q != ',' && *q != '}' && *q != ']' && *q != ' ' && *q != '\r' && *q != '\n')
            q++;
        *start = p;
        *len = (size_t)(q - p);
        return *len > 0;
    }
}

static int json_extract_int(const char *json, const char *key, int def)
{
    const char *p = json_find_value(json, key);
    if (!p)
        return def;
    return atoi(p);
}

static bool json_extract_bool(const char *json, const char *key, bool def)
{
    const char *p = json_find_value(json, key);
    if (!p)
        return def;
    if (strncmp(p, "true", 4) == 0)
        return true;
    if (strncmp(p, "false", 5) == 0)
        return false;
    return def;
}

/* ----------------------------- Configuration from the ESP + handshake -------
 *
 * The N58 holds no MQTT settings of its own. After every boot of either side the two run a
 * handshake and the ESP delivers the configuration over the UART; MQTT stays idle until it
 * has arrived (see docs/ARCHITECTURE.md section 9).
 *
 *   hello / hello_ack   each side announces itself; a hello carrying a new boot id means
 *                       "that side restarted" and re-runs the handshake
 *   cfg_req             N58 asks for the parts it is still missing (retried every 2 s)
 *   cfg_mqtt            ESP delivers the settings (the ESP may also push them at any time)
 *   cfg_ack / hs_ready  N58 confirms the settings, then confirms the handshake is complete
 *
 * Restart rules:
 *   N58 restarts -> it sends hello until the ESP answers, then pulls the configuration.
 *   ESP restarts -> its hello makes the N58 drop to "not ready" and pull again. The running
 *                   MQTT configuration stays active until the new one arrives, and is
 *                   re-applied only if it differs.
 */
#define HS_PROTO 1
#define HS_HELLO_PERIOD_MS 1000
#define HS_CFG_REQ_PERIOD_MS 2000

typedef struct
{
    bool enabled;
    char host[128];
    uint32_t port;
    char client_id[128];
    char username[128];
    char password[128];
    bool tls;
    int qos;
    int keepalive_s;
    char subs[MQTT_SUBS_MAX][PAHO_TOPIC_LEN_MAX + 1];
    int subs_count;
    char publish_prefix[128];
    char will_topic[PAHO_TOPIC_LEN_MAX + 1]; /* "" = no last will */
    char will_payload[WILL_PAYLOAD_MAX + 1];
    bool will_retain;
} mqtt_cfg_t;

typedef enum { HS_HELLO = 0, HS_CFG, HS_READY } hs_state_t;

static mqtt_cfg_t cfg_mqtt_new;            /* parsed, waiting for modem_link_task to apply */
static mqtt_cfg_t cfg_mqtt_active;         /* what the MQTT globals currently reflect */
static bool cfg_mqtt_active_valid = false;
static volatile bool cfg_mqtt_pending = false;

static volatile hs_state_t hs_state = HS_HELLO;
static uint32_t n58_boot_id = 0;
static uint32_t esp_boot_id = 0;
static bool hs_peer_alive = false;
static bool hs_got_mqtt = false;
static int64 hs_cfg_next_ms = 0;
static nwy_osiThread_t *hs_thread = NULL;

static int64 hs_now_ms(void)
{
    return nwy_get_up_time_us_int64() / 1000;
}

static void cfg_lock(void)
{
    if (cfg_mutex)
        nwy_lock_mutex(cfg_mutex, 0);
}

static void cfg_unlock(void)
{
    if (cfg_mutex)
        nwy_unlock_mutex(cfg_mutex);
}

static bool json_extract_u32(const char *json, const char *key, uint32_t *out)
{
    const char *p = json_find_value(json, key);
    char *end;
    unsigned long v;
    if (!p || *p < '0' || *p > '9')
        return false;
    v = strtoul(p, &end, 10);
    if (end == p)
        return false;
    *out = (uint32_t)v;
    return true;
}

/* Reads the "subscribe" string array into subs[], returns how many topics were found */
static int parse_subscribe_array(const char *json, char (*subs)[PAHO_TOPIC_LEN_MAX + 1], int *count)
{
    const char *arr;
    const char *p;
    int n = 0;

    *count = 0;
    arr = json_find_value(json, "subscribe");
    if (!arr || *arr != '[')
        return 0;

    p = arr + 1;
    while (*p && n < MQTT_SUBS_MAX)
    {
        p = json_skip_ws(p);
        if (*p == ']')
            break;
        if (*p == ',')
        {
            p++;
            continue;
        }
        if (*p == '"')
        {
            size_t i = 0;
            p++;
            while (*p && *p != '"' && i < PAHO_TOPIC_LEN_MAX)
            {
                if (*p == '\\' && *(p + 1))
                    p++;
                subs[n][i++] = *p++;
            }
            subs[n][i] = '\0';
            if (*p == '"')
                p++;
            if (i > 0)
                n++;
            continue;
        }
        break;
    }
    *count = n;
    return n;
}

static bool mqtt_cfg_parse(const char *json, mqtt_cfg_t *c, char *err, size_t err_sz)
{
    int port;

    memset(c, 0, sizeof(*c));
    err[0] = '\0';

    c->enabled = json_extract_bool(json, "enabled", true);
    c->port = 1883;
    c->qos = 1;
    c->keepalive_s = 60;

    json_extract_string(json, "host", c->host, sizeof(c->host));
    json_extract_string(json, "client_id", c->client_id, sizeof(c->client_id));
    json_extract_string(json, "username", c->username, sizeof(c->username));
    json_extract_string(json, "password", c->password, sizeof(c->password));
    json_extract_string(json, "publish_prefix", c->publish_prefix, sizeof(c->publish_prefix));
    c->tls = json_extract_bool(json, "tls", false);
    c->qos = json_extract_int(json, "qos", 1);
    c->keepalive_s = json_extract_int(json, "keepalive_s", 60);
    if (c->qos < 0 || c->qos > 2)
        c->qos = 1;
    if (c->keepalive_s < 10)
        c->keepalive_s = 60;

    port = json_extract_int(json, "port", 1883);
    if (c->enabled)
    {
        if (c->host[0] == '\0')
        {
            snprintf(err, err_sz, "host missing");
            return false;
        }
        if (port < 1 || port > 65535)
        {
            snprintf(err, err_sz, "invalid port");
            return false;
        }
    }
    c->port = (uint32_t)(port > 0 ? port : 1883);

    parse_subscribe_array(json, c->subs, &c->subs_count);

    json_extract_string(json, "will_topic", c->will_topic, sizeof(c->will_topic));
    json_extract_string(json, "will_payload", c->will_payload, sizeof(c->will_payload));
    c->will_retain = json_extract_bool(json, "will_retain", true);

    if (c->client_id[0] == '\0')
        strncpy(c->client_id, "satvam-wd-n58", sizeof(c->client_id) - 1);
    return true;
}

/* Copies a validated MQTT configuration into the globals the MQTT code reads.
 * The caller holds mqtt_mutex. */
static void mqtt_cfg_apply_globals(const mqtt_cfg_t *c)
{
    memset(ct_mqtt_url, 0, sizeof(ct_mqtt_url));
    memset(ct_mqtt_username, 0, sizeof(ct_mqtt_username));
    memset(ct_mqtt_password, 0, sizeof(ct_mqtt_password));
    memset(ct_mqtt_device_id, 0, sizeof(ct_mqtt_device_id));
    memset(ct_mqtt_req_topic, 0, sizeof(ct_mqtt_req_topic));
    strncpy(ct_mqtt_url, c->host, sizeof(ct_mqtt_url) - 1);
    strncpy(ct_mqtt_username, c->username, sizeof(ct_mqtt_username) - 1);
    strncpy(ct_mqtt_password, c->password, sizeof(ct_mqtt_password) - 1);
    strncpy(ct_mqtt_device_id, c->client_id, sizeof(ct_mqtt_device_id) - 1);
    strncpy(ct_mqtt_req_topic, c->publish_prefix, sizeof(ct_mqtt_req_topic) - 1);
    ct_mqtt_port = c->port;
    mqtt_ssl_mode = c->tls ? 1 : 0;
    mqtt_qos = c->qos;
    mqtt_keepalive = c->keepalive_s;
    memcpy(ct_mqtt_subs, c->subs, sizeof(ct_mqtt_subs));
    ct_mqtt_subs_count = c->subs_count;
    memset(ct_will_topic, 0, sizeof(ct_will_topic));
    memset(ct_will_payload, 0, sizeof(ct_will_payload));
    strncpy(ct_will_topic, c->will_topic, sizeof(ct_will_topic) - 1);
    strncpy(ct_will_payload, c->will_payload, sizeof(ct_will_payload) - 1);
    ct_will_retain = c->will_retain;
    mqtt_config_ok = c->enabled;
}

/* Runs in modem_link_task: applies a freshly received MQTT configuration. A changed
 * configuration drops the current session so it reconnects with the new settings; an
 * identical one (e.g. after an ESP reboot) leaves the session alone. */
static void cfg_service(void)
{
    static mqtt_cfg_t snap;
    bool have = false;

    cfg_lock();
    if (cfg_mqtt_pending)
    {
        memcpy(&snap, &cfg_mqtt_new, sizeof(snap));
        cfg_mqtt_pending = false;
        have = true;
    }
    cfg_unlock();
    if (!have)
        return;

    if (cfg_mqtt_active_valid && memcmp(&snap, &cfg_mqtt_active, sizeof(snap)) == 0)
    {
        nwy_ext_echo("\r\n[CFG] mqtt unchanged, keeping the running session");
        return;
    }

    if (mqtt_mutex)
        nwy_lock_mutex(mqtt_mutex, 0);
    if (MQTTIsConnected(&paho_mqtt_client))
    {
        nwy_ext_echo("\r\n[CFG] mqtt changed, dropping the session to reconnect");
        mqtt_transport_reset();
    }
    mqtt_cfg_apply_globals(&snap);
    if (mqtt_mutex)
        nwy_unlock_mutex(mqtt_mutex);

    memcpy(&cfg_mqtt_active, &snap, sizeof(snap));
    cfg_mqtt_active_valid = true;
    nwy_ext_echo("\r\n[CFG] mqtt applied: %s host=%s port=%u tls=%d client_id=%s user=%s subs=%d prefix=%s",
                 snap.enabled ? "enabled" : "DISABLED", snap.host, (unsigned)snap.port, (int)snap.tls,
                 snap.client_id, snap.username[0] ? "set" : "none", snap.subs_count,
                 snap.publish_prefix);
    nwy_ext_echo("\r\n[CFG] last will: %s%s", snap.will_topic[0] ? snap.will_topic : "none",
                 snap.will_topic[0] && snap.will_retain ? " (retained)" : "");
}

/* ---- handshake state machine ---- */


static void hs_on_cfg_part(void)
{
    bool became_ready = false;

    cfg_lock();
    hs_got_mqtt = true;
    hs_peer_alive = true;
    if (hs_got_mqtt && hs_state != HS_READY)
    {
        hs_state = HS_READY;
        became_ready = true;
    }
    else if (hs_state == HS_HELLO)
    {
        hs_state = HS_CFG;
    }
    cfg_unlock();

    if (became_ready)
    {
        nwy_ext_echo("\r\n[HS] handshake complete, ESP is ready");
        nwy_uart_printf("$hs_ready${\"boot\":%lu,\"peer_boot\":%lu}$",
                        (unsigned long)n58_boot_id, (unsigned long)esp_boot_id);
        time_push_due = true; /* the (new) ESP needs the time */
    }
}

/* ESP -> N58 $hello$: the ESP (re)started, or is still retrying its hello */
static void hs_on_peer_hello(const char *json)
{
    char role[8];
    uint32_t boot = 0;
    uint32_t known;
    bool restart;
    int proto = json_extract_int(json, "proto", HS_PROTO);

    if (json_extract_string(json, "role", role, sizeof(role)) && strcmp(role, "esp") != 0)
    {
        nwy_ext_echo("\r\n[HS] hello with role=%s ignored", role);
        return;
    }
    json_extract_u32(json, "boot", &boot);

    cfg_lock();
    restart = (boot == 0) || (esp_boot_id == 0) || (boot != esp_boot_id);
    esp_boot_id = boot;
    known = n58_boot_id;
    hs_peer_alive = true;
    if (restart)
    {
        /* New ESP life: forget which parts were delivered and pull them again. The active
         * MQTT configuration keeps running until the new one arrives. */
        hs_got_mqtt = false;
        hs_state = HS_CFG;
        hs_cfg_next_ms = 0;
    }
    else if (hs_state == HS_HELLO)
    {
        hs_state = HS_CFG;
        hs_cfg_next_ms = 0;
    }
    cfg_unlock();

    nwy_ext_echo("\r\n[HS] hello from ESP (boot=%lu proto=%d)%s", (unsigned long)boot, proto,
                 restart ? " -> ESP (re)started, pulling configuration" : " (retry)");
    nwy_uart_printf("$hello_ack${\"role\":\"n58\",\"proto\":%d,\"boot\":%lu,\"peer_boot\":%lu}$",
                    HS_PROTO, (unsigned long)known, (unsigned long)boot);
}

/* ESP -> N58 $hello_ack$: the ESP saw our hello */
static void hs_on_peer_ack(const char *json)
{
    uint32_t boot = 0;
    uint32_t peer_boot = 0;
    bool have_peer = json_extract_u32(json, "peer_boot", &peer_boot);

    if (have_peer && peer_boot != n58_boot_id)
    {
        nwy_ext_echo("\r\n[HS] stale hello_ack ignored (peer_boot=%lu)", (unsigned long)peer_boot);
        return;
    }
    json_extract_u32(json, "boot", &boot);

    cfg_lock();
    hs_peer_alive = true;
    if (boot != 0)
        esp_boot_id = boot;
    if (hs_state == HS_HELLO)
    {
        hs_state = HS_CFG;
        hs_cfg_next_ms = 0;
    }
    cfg_unlock();
    nwy_ext_echo("\r\n[HS] hello_ack from ESP (boot=%lu)", (unsigned long)boot);
}

/* ESP -> N58 $cfg_mqtt$ */
static void cfg_mqtt_receive(const char *json)
{
    static mqtt_cfg_t parsed;
    char err[64];
    bool ok = mqtt_cfg_parse(json, &parsed, err, sizeof(err));

    if (ok)
    {
        cfg_lock();
        memcpy(&cfg_mqtt_new, &parsed, sizeof(cfg_mqtt_new));
        cfg_mqtt_pending = true;
        cfg_unlock();
        nwy_ext_echo("\r\n[CFG] mqtt received from ESP (%s, host=%s)",
                     parsed.enabled ? "enabled" : "disabled", parsed.host[0] ? parsed.host : "-");
        nwy_uart_printf("$cfg_ack${\"part\":\"mqtt\",\"ok\":true}$");
        hs_on_cfg_part();
    }
    else
    {
        nwy_ext_echo("\r\n[CFG] mqtt rejected: %s", err);
        nwy_uart_printf("$cfg_ack${\"part\":\"mqtt\",\"ok\":false,\"err\":\"%s\"}$", err);
    }
}

/* Sends hello until the ESP answers, then asks for the configuration parts still missing. */
static void hs_task(void *param)
{
    int64 next_hello = 0;
    int hello_count = 0;
    int req_count = 0;
    int64 next_sig = 0;
    int64 next_sig_check = 0;
    int64 next_time = 0;
    uint8_t last_sig = 255;
    (void)param;

    nwy_uart_printf("$modem_ready$"); /* legacy announce, kept for older ESP firmware */

    while (1)
    {
        int64 now = hs_now_ms();
        hs_state_t st;
        bool need_mqtt;
        bool send_req = false;

        cfg_lock();
        st = hs_state;
        need_mqtt = !hs_got_mqtt;
        if (st == HS_CFG && now >= hs_cfg_next_ms)
        {
            hs_cfg_next_ms = now + HS_CFG_REQ_PERIOD_MS;
            send_req = true;
        }
        cfg_unlock();

        if (st == HS_HELLO)
        {
            if (now >= next_hello)
            {
                next_hello = now + HS_HELLO_PERIOD_MS;
                nwy_uart_printf("$hello${\"role\":\"n58\",\"proto\":%d,\"boot\":%lu,\"fw\":\"%s\"}$",
                                HS_PROTO, (unsigned long)n58_boot_id, APP_VERSION_STR);
                if (++hello_count % 10 == 0)
                    nwy_ext_echo("\r\n[HS] still no answer from the ESP (%d hellos sent)", hello_count);
            }
        }
        else
        {
            hello_count = 0;
            next_hello = 0;
        }

        if (send_req)
        {
            nwy_uart_printf("$cfg_req${\"boot\":%lu,\"need\":[%s]}$", (unsigned long)n58_boot_id,
                            need_mqtt ? "\"mqtt\"" : "");
            if (++req_count % 5 == 1)
                nwy_ext_echo("\r\n[HS] waiting for the ESP configuration (request #%d)", req_count);
        }
        else if (st == HS_READY)
        {
            req_count = 0;
        }

        /* Signal quality for the ESP's status page: every 10 s, and at once when it changes by 2 or more. */
        if (st == HS_READY && now >= next_sig_check)
        {
            uint8_t sig = 99;
            next_sig_check = now + 2000;
            if (nwy_nw_get_signal_csq(&sig) != 0)
                sig = 99;
            if (now >= next_sig || last_sig == 255 || (sig != last_sig && (sig > last_sig ? sig - last_sig : last_sig - sig) >= 2))
            {
                next_sig = now + 10000;
                last_sig = sig;
                nwy_uart_printf("$sig${\"csq\":%u}$", (unsigned)sig);
            }
        }

        /* UTC time for the ESP (it checks the expiry of dispense commands): after every NTP sync,
         * after the handshake, and every 10 minutes. */
        if (st == HS_READY && (time_push_due || now >= next_time))
        {
            if (time_push_to_esp())
            {
                time_push_due = false;
                next_time = now + TIME_PUSH_PERIOD_MS;
            }
            else
            {
                next_time = now + 5000; /* not synced yet */
            }
        }
        nwy_sleep(100);
    }
}

static void hs_task_init(void)
{
    /* The id only has to differ between two lives of the N58 so the ESP can tell a retry from
     * a restart; the uptime at start is enough and stays below 2^31. */
    n58_boot_id = ((uint32_t)nwy_get_up_time_us_int64() | 1u) & 0x7FFFFFFFu;
    if (hs_thread == NULL)
        hs_thread = nwy_create_thread("hs_task", hs_task, NULL, NWY_OSI_PRIORITY_NORMAL, 1024 * 6, 8);
}

/* ----------------------------- MQTT client -------------------------------- */

static void mqtt_transport_reset(void)
{
    if (MQTTIsConnected(&paho_mqtt_client))
    {
        MQTTDisconnect(&paho_mqtt_client);
    }
    NetworkDisconnect(&paho_network_s);
    if (g_nwy_paho_writebuf)
    {
        free(g_nwy_paho_writebuf);
        g_nwy_paho_writebuf = NULL;
    }
    if (g_nwy_paho_readbuf)
    {
        free(g_nwy_paho_readbuf);
        g_nwy_paho_readbuf = NULL;
    }
    mqtt_subscribed = false;
}

static void messageArrived(MessageData *md)
{
    static char s_flat[PAHO_MSG_LEN_MAX + 1];
    static char s_envelope[PAHO_MSG_LEN_MAX + PAHO_TOPIC_LEN_MAX + 64];
    char topic[PAHO_TOPIC_LEN_MAX + 1];
    size_t topic_len;
    size_t len;
    size_t i;
    char preview[201];
    size_t preview_len;
    int en;

    topic_len = md->topicName->lenstring.len;
    if (topic_len > PAHO_TOPIC_LEN_MAX)
        topic_len = PAHO_TOPIC_LEN_MAX;
    memcpy(topic, md->topicName->lenstring.data, topic_len);
    topic[topic_len] = '\0';

    len = md->message->payloadlen;
    if (len > PAHO_MSG_LEN_MAX)
        len = PAHO_MSG_LEN_MAX;

    preview_len = len < sizeof(preview) - 1 ? len : sizeof(preview) - 1;
    memcpy(preview, md->message->payload, preview_len);
    preview[preview_len] = '\0';

    nwy_ext_echo("\r\n=== MQTT messageArrived ===");
    nwy_ext_echo("\r\ntopic=%s len=%d", topic, (int)len);
    nwy_ext_echo("\r\npayload=%s%s", preview, len > preview_len ? "...(truncated)" : "");

    /* NOTE: this runs inside MQTTYield with mqtt_mutex held, so it must never publish. */
    memcpy(s_flat, md->message->payload, len);
    s_flat[len] = '\0';
    for (i = 0; i < len; i++)
    {
        if (s_flat[i] == '\r' || s_flat[i] == '\n')
            s_flat[i] = ' ';
    }

    if (s_flat[0] == '{' || s_flat[0] == '[')
    {
        en = snprintf(s_envelope, sizeof(s_envelope),
                      "$mqtt_down${\"topic\":\"%s\",\"payload\":%s}$", topic, s_flat);
    }
    else
    {
        en = snprintf(s_envelope, sizeof(s_envelope),
                      "$mqtt_down${\"topic\":\"%s\",\"payload\":\"%s\"}$", topic, s_flat);
    }
    if (en > 0 && (size_t)en < sizeof(s_envelope))
    {
        nwy_uart_send_raw(s_envelope, (size_t)en);
        return;
    }
    nwy_uart_send_raw(s_flat, len);
}

static void ct_subscribe(void)
{
    int i;
    int sub_rc;

    if (!MQTTIsConnected(&paho_mqtt_client))
    {
        nwy_uart_printf("MQTT not connected");
        return;
    }

    if (ct_mqtt_subs_count <= 0)
    {
        nwy_ext_echo("\r\n[MQTT] no subscribe[] topics in the configuration");
        nwy_uart_printf("MQTT connected");
        return;
    }

    mqtt_subscribed = true;
    for (i = 0; i < ct_mqtt_subs_count; i++)
    {
        sub_rc = MQTTSubscribe(&paho_mqtt_client, ct_mqtt_subs[i], mqtt_qos, messageArrived);
        if (sub_rc == SUCCESS)
        {
            nwy_ext_echo("\r\nMQTT Sub ok: %s", ct_mqtt_subs[i]);
            nwy_uart_printf("MQTT Sub ok");
        }
        else
        {
            nwy_ext_echo("\r\nMQTT Sub error:%d topic=%s", sub_rc, ct_mqtt_subs[i]);
            mqtt_subscribed = false;
        }
    }
}

static int ct_publish(const char *topic, const char *payload, size_t payload_len, bool retain)
{
    int rc;

    if (NULL == mqtt_mutex)
        mqtt_mutex = nwy_create_mutex();
    if (mqtt_mutex)
        nwy_lock_mutex(mqtt_mutex, 0);

    if (!MQTTIsConnected(&paho_mqtt_client))
    {
        nwy_ext_echo("\r\nMQTT not connected, publish not sent topic=%s", topic);
        nwy_uart_printf("MQTT not connected");
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        return -1;
    }
    if (payload_len > PAHO_MSG_LEN_MAX)
        payload_len = PAHO_MSG_LEN_MAX;

    memset(paho_mqtt_at_param.topic, 0, sizeof(paho_mqtt_at_param.topic));
    strncpy(paho_mqtt_at_param.topic, topic, sizeof(paho_mqtt_at_param.topic) - 1);
    memcpy(paho_mqtt_at_param.message, payload, payload_len);
    paho_mqtt_at_param.message[payload_len] = '\0';
    paho_mqtt_at_param.message_len = (int)payload_len;
    paho_mqtt_at_param.qos = mqtt_qos;
    paho_mqtt_at_param.retained = retain ? 1 : 0;

    memset(&pubmsg, 0, sizeof(pubmsg));
    pubmsg.payload = (void *)paho_mqtt_at_param.message;
    pubmsg.payloadlen = paho_mqtt_at_param.message_len;
    pubmsg.qos = paho_mqtt_at_param.qos;
    pubmsg.retained = retain ? 1 : 0;

    rc = nwy_MQTTPublish(&paho_mqtt_client, paho_mqtt_at_param.topic, &pubmsg);
    if (rc != 0)
        nwy_ext_echo("\r\nMQTT publish failed rc=%d topic=%s", rc, topic);
    else
        nwy_ext_echo("\r\nMQTT published ok topic=%s len=%d%s", topic, (int)payload_len, retain ? " retained" : "");

    if (mqtt_mutex)
        nwy_unlock_mutex(mqtt_mutex);
    return rc == 0 ? 0 : -1;
}

/* ----------------------------- Offline publish queue ----------------------
 *
 * While MQTT is down (or a publish fails) the ESP's messages are kept here, oldest first, and
 * modem_link_task publishes them once the connection is back. A retained message replaces an
 * older queued one on the same topic (only the latest status matters). When the queue is full
 * the oldest message is dropped. Everything is lost if the N58 restarts.
 */
#define Q_MAX 10

typedef struct
{
    bool used;
    bool retain;
    char topic[PAHO_TOPIC_LEN_MAX + 1];
    uint16_t len;
    char payload[PAHO_MSG_LEN_MAX + 1];
} q_item_t;

static q_item_t q_items[Q_MAX]; /* q_items[0] is the oldest */
static int q_count = 0;
static uint32_t q_dropped = 0;

static void q_lock(void)
{
    if (q_mutex)
        nwy_lock_mutex(q_mutex, 0);
}

static void q_unlock(void)
{
    if (q_mutex)
        nwy_unlock_mutex(q_mutex);
}

static void q_remove_locked(int i)
{
    if (i < q_count - 1)
        memmove(&q_items[i], &q_items[i + 1], sizeof(q_item_t) * (size_t)(q_count - 1 - i));
    q_count--;
    q_items[q_count].used = false;
}

static void q_push(const char *topic, const char *payload, size_t len, bool retain)
{
    int i;
    q_item_t *it;

    if (len > PAHO_MSG_LEN_MAX)
        len = PAHO_MSG_LEN_MAX;
    q_lock();
    if (retain)
    {
        for (i = 0; i < q_count; i++)
        {
            if (q_items[i].retain && strcmp(q_items[i].topic, topic) == 0)
            {
                q_remove_locked(i);
                break;
            }
        }
    }
    if (q_count == Q_MAX)
    {
        q_remove_locked(0);
        q_dropped++;
        nwy_ext_echo("\r\n[Q] full, oldest message dropped (%lu dropped so far)", (unsigned long)q_dropped);
    }
    it = &q_items[q_count++];
    it->used = true;
    it->retain = retain;
    strncpy(it->topic, topic, sizeof(it->topic) - 1);
    it->topic[sizeof(it->topic) - 1] = '\0';
    memcpy(it->payload, payload, len);
    it->payload[len] = '\0';
    it->len = (uint16_t)len;
    nwy_ext_echo("\r\n[Q] queued topic=%s (%d waiting)", topic, q_count);
    q_unlock();
}

static int q_waiting(void)
{
    int n;
    q_lock();
    n = q_count;
    q_unlock();
    return n;
}

/* Publishes queued messages in order; stops at the first one that fails. Runs in modem_link_task. */
static void q_flush(void)
{
    static q_item_t head; /* copy, so the lock is not held while publishing */

    while (MQTTIsConnected(&paho_mqtt_client))
    {
        q_lock();
        if (q_count == 0)
        {
            q_unlock();
            return;
        }
        memcpy(&head, &q_items[0], sizeof(head));
        q_unlock();

        if (ct_publish(head.topic, head.payload, head.len, head.retain) != 0)
            return;

        q_lock();
        /* drop the item we sent, unless q_push replaced it meanwhile */
        if (q_count > 0 && q_items[0].len == head.len && strcmp(q_items[0].topic, head.topic) == 0 &&
            memcmp(q_items[0].payload, head.payload, head.len) == 0)
            q_remove_locked(0);
        q_unlock();
    }
}

/* Publishes now, or queues when MQTT is down, the publish fails, or older messages are still
 * waiting (so the order is kept). */
static void publish_or_queue(const char *topic, const char *payload, size_t len, bool retain)
{
    if (q_waiting() == 0 && MQTTIsConnected(&paho_mqtt_client) && ct_publish(topic, payload, len, retain) == 0)
        return;
    q_push(topic, payload, len, retain);
}

static int ct_MQTT_connect(void)
{
    int rc;

    if (!mqtt_config_ok || ct_mqtt_port == 0 || ct_mqtt_url[0] == '\0')
    {
        nwy_ext_echo("\r\n[MQTT] connect skipped, no valid MQTT configuration from the ESP yet");
        nwy_uart_printf("PLEASE CONFIGURE THE MQTT CREDENTIALS");
        return -1;
    }

    if (NULL == mqtt_mutex)
        mqtt_mutex = nwy_create_mutex();
    if (mqtt_mutex)
        nwy_lock_mutex(mqtt_mutex, 0);

    if (MQTTIsConnected(&paho_mqtt_client))
    {
        nwy_ext_echo("\r\npaho mqtt already connected");
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        return 0;
    }

    mqtt_transport_reset();

    memset(&paho_mqtt_at_param, 0, sizeof(paho_mqtt_at_param));
    strncpy(paho_mqtt_at_param.host_name, ct_mqtt_url, sizeof(paho_mqtt_at_param.host_name) - 1);
    paho_mqtt_at_param.port = ct_mqtt_port;
    strncpy(paho_mqtt_at_param.clientID, ct_mqtt_device_id, sizeof(paho_mqtt_at_param.clientID) - 1);
    strncpy(paho_mqtt_at_param.username, ct_mqtt_username, sizeof(paho_mqtt_at_param.username) - 1);
    strncpy(paho_mqtt_at_param.password, ct_mqtt_password, sizeof(paho_mqtt_at_param.password) - 1);
    paho_mqtt_at_param.paho_ssl_tcp_conf.sslmode = mqtt_ssl_mode;
    paho_mqtt_at_param.cleanflag = 1;
    paho_mqtt_at_param.keepalive = mqtt_keepalive;

    g_nwy_paho_writebuf = (unsigned char *)malloc(PAHO_PLAYOAD_LEN_MAX);
    g_nwy_paho_readbuf = (unsigned char *)malloc(PAHO_PLAYOAD_LEN_MAX);
    if (!g_nwy_paho_writebuf || !g_nwy_paho_readbuf)
    {
        nwy_ext_echo("\r\nmalloc MQTT buffers failed");
        mqtt_transport_reset();
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        return -1;
    }

    memset(&paho_network_s, 0, sizeof(paho_network_s));
    NetworkInit(&paho_network_s);
    nwy_ext_echo("\r\nNetworkConnect %s:%u tls=%d", ct_mqtt_url, (unsigned)ct_mqtt_port, mqtt_ssl_mode);
    rc = NetworkConnect(&paho_network_s, paho_mqtt_at_param.host_name, paho_mqtt_at_param.port);
    if (rc < 0)
    {
        nwy_ext_echo("\r\nNetworkConnect err rc=%d", rc);
        mqtt_transport_reset();
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        return rc;
    }

    MQTTClientInit(&paho_mqtt_client, &paho_network_s, 10000,
                   g_nwy_paho_writebuf, PAHO_PLAYOAD_LEN_MAX,
                   g_nwy_paho_readbuf, PAHO_PLAYOAD_LEN_MAX);
    MQTTClientInit_defaultMessage(&paho_mqtt_client, messageArrived);

    data = (MQTTPacket_connectData)MQTTPacket_connectData_initializer;
    data.clientID.cstring = paho_mqtt_at_param.clientID;
    if (strlen(ct_mqtt_username) > 0)
    {
        data.username.cstring = paho_mqtt_at_param.username;
        data.password.cstring = paho_mqtt_at_param.password;
    }
    data.keepAliveInterval = paho_mqtt_at_param.keepalive;
    data.cleansession = 1;
    data.willFlag = 0;
    if (ct_will_topic[0] != '\0')
    {
        /* the broker publishes this when the connection drops without a clean disconnect */
        data.willFlag = 1;
        data.will.topicName.cstring = ct_will_topic;
        data.will.message.cstring = ct_will_payload;
        data.will.retained = ct_will_retain ? 1 : 0;
        data.will.qos = (char)mqtt_qos;
    }
    data.MQTTVersion = 4;

    rc = nwy_MQTTConnect(&paho_mqtt_client, &data);
    if (rc != 0)
    {
        nwy_ext_echo("\r\nMQTT connect failed rc=%d", rc);
        nwy_uart_printf("MQTT not connected");
        mqtt_transport_reset();
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        return rc;
    }

    nwy_ext_echo("\r\nMQTT connected: host=%s:%u client_id=%s",
                 ct_mqtt_url, (unsigned)ct_mqtt_port, ct_mqtt_device_id);
    nwy_uart_printf("MQTT connected");
    ct_subscribe();
    nwy_paho_yeild_task_init();

    if (mqtt_mutex)
        nwy_unlock_mutex(mqtt_mutex);
    return 0;
}

void nwy_paho_cycle(void *param)
{
    (void)param;
    while (1)
    {
        /* Yield shares paho_mqtt_client buffers with ct_publish/ct_MQTT_connect,
         * so serialise on mqtt_mutex; short slice keeps publish latency low. */
        if (mqtt_mutex)
            nwy_lock_mutex(mqtt_mutex, 0);
        if (MQTTIsConnected(&paho_mqtt_client))
            MQTTYield(&paho_mqtt_client, 100);
        if (mqtt_mutex)
            nwy_unlock_mutex(mqtt_mutex);
        nwy_sleep(100);
    }
}

static nwy_osiThread_t *nwy_paho_yeild_task_init(void)
{
    if (nwy_paho_task_id == NULL)
    {
        nwy_paho_task_id = nwy_create_thread("neo_paho_yeild_task", nwy_paho_cycle,
                                             NULL, NWY_OSI_PRIORITY_NORMAL, 1024 * 4, 4);
    }
    else
    {
        nwy_resume_thread(nwy_paho_task_id);
    }
    return nwy_paho_task_id;
}

static void modem_link_task(void *param)
{
    int64 last_try = -MQTT_RECONNECT_DELAY_MS;
    (void)param;

    while (1)
    {
        if (s_n58_reboot_pending)
        {
            nwy_ext_echo("\r\n[N58] soft reboot starting");
            nwy_uart_printf("N58 reboot starting");
            nwy_sleep(500);
            if (nwy_power_off(N58_POWER_OFF_RESET) != 1)
            {
                nwy_sleep(500);
                nwy_power_off(N58_POWER_OFF_RESET);
            }
        }

        /* Applies the MQTT settings the ESP delivered (handshake section). Until they have
         * arrived mqtt_config_ok stays false and nothing connects. */
        cfg_service();

        if (mqtt_config_ok && network_data_ready && !MQTTIsConnected(&paho_mqtt_client) &&
            (hs_now_ms() - last_try) >= MQTT_RECONNECT_DELAY_MS)
        {
            last_try = hs_now_ms();
            nwy_ext_echo("\r\n[MQTT] connect attempt");
            ct_MQTT_connect();
        }
        q_flush();
        nwy_sleep(500);
    }
}

static void modem_link_task_init(void)
{
    if (modem_link_thread == NULL)
        modem_link_thread = nwy_create_thread("modem_link_task", modem_link_task,
                                              NULL, NWY_OSI_PRIORITY_NORMAL, 1024 * 16, 4);
}

/* ----------------------------- UART command dialect ----------------------- */

static const char *next_dollar_field(const char **cursor, size_t *field_len)
{
    const char *start = *cursor;
    const char *end = strchr(start, '$');
    if (!end)
        return NULL;
    *field_len = (size_t)(end - start);
    *cursor = end + 1;
    return start;
}

static const char *handle_config_mqtt_data_command(const char *str)
{
    const char *cursor = str + strlen("$config_mqtt_data$");
    const char *f;
    size_t flen;
    char topicLabel[PAHO_TOPIC_LEN_MAX + 1];
    const char *payload_ptr;
    size_t payload_len;

    f = next_dollar_field(&cursor, &flen);
    if (!f || flen >= sizeof(uart_buff))
    {
        nwy_ext_echo("\r\n$config_mqtt_data$ malformed");
        return NULL;
    }
    memcpy(uart_buff, f, flen);
    uart_buff[flen] = '\0';

    if (json_extract_string(uart_buff, "topic", topicLabel, sizeof(topicLabel)) &&
        json_extract_raw_value(uart_buff, "payload", &payload_ptr, &payload_len))
    {
        /* "retain" and "abs" must come before "payload" (the lookup takes the first match) */
        bool retain = json_extract_bool(uart_buff, "retain", false);
        if (strstr(uart_buff, "\"abs\":true") != NULL || strstr(uart_buff, "\"abs\": true") != NULL)
        {
            publish_or_queue(topicLabel, payload_ptr, payload_len, retain);
            return cursor;
        }
        {
            char fullTopic[PAHO_TOPIC_LEN_MAX + 1];
            if (ct_mqtt_req_topic[0] != '\0')
                snprintf(fullTopic, sizeof(fullTopic), "%s/%s", ct_mqtt_req_topic, topicLabel);
            else
                strncpy(fullTopic, topicLabel, sizeof(fullTopic) - 1);
            publish_or_queue(fullTopic, payload_ptr, payload_len, retain);
        }
    }
    else
    {
        if (ct_mqtt_req_topic[0] != '\0')
            publish_or_queue(ct_mqtt_req_topic, uart_buff, flen, false);
        else
            nwy_ext_echo("\r\n$config_mqtt_data$ no topic/prefix — drop");
    }
    return cursor;
}

/* Generic handler for "$name$<json>$" frames: copies the JSON into uart_buff and calls fn. */
static const char *handle_json_frame(const char *str, size_t prefix_len, const char *name,
                                     void (*fn)(const char *json))
{
    const char *cursor = str + prefix_len;
    const char *f;
    size_t flen;

    f = next_dollar_field(&cursor, &flen);
    if (!f || flen >= sizeof(uart_buff))
    {
        nwy_ext_echo("\r\n%s malformed or too large (%u bytes, max %u)", name,
                     (unsigned)(f ? flen : 0), (unsigned)(sizeof(uart_buff) - 1));
        return NULL;
    }
    memcpy(uart_buff, f, flen);
    uart_buff[flen] = '\0';
    fn(uart_buff);
    return cursor;
}

static const char *dispatch_one_command(const char *str)
{
    if (memcmp(str, "$config_mqtt_data$", strlen("$config_mqtt_data$")) == 0)
        return handle_config_mqtt_data_command(str);

    /* Handshake and configuration (see the handshake section) */
    if (memcmp(str, "$hello$", strlen("$hello$")) == 0)
        return handle_json_frame(str, strlen("$hello$"), "$hello$", hs_on_peer_hello);

    if (memcmp(str, "$hello_ack$", strlen("$hello_ack$")) == 0)
        return handle_json_frame(str, strlen("$hello_ack$"), "$hello_ack$", hs_on_peer_ack);

    if (memcmp(str, "$cfg_mqtt$", strlen("$cfg_mqtt$")) == 0)
        return handle_json_frame(str, strlen("$cfg_mqtt$"), "$cfg_mqtt$", cfg_mqtt_receive);

    if (memcmp(str, "$query_mqtt_status$", strlen("$query_mqtt_status$")) == 0)
    {
        const char *reply;
        if (MQTTIsConnected(&paho_mqtt_client))
            reply = mqtt_subscribed ? "MQTT Sub ok" : "MQTT connected";
        else
            reply = "MQTT not connected";
        nwy_ext_echo("\r\n[ESP] query_mqtt_status -> %s", reply);
        nwy_uart_printf("%s", reply);
        return str + strlen("$query_mqtt_status$");
    }

    if (memcmp(str, "$n58_reboot$", strlen("$n58_reboot$")) == 0)
    {
        nwy_ext_echo("\r\n[N58] $n58_reboot$ accepted");
        nwy_uart_printf("N58 reboot accepted");
        s_n58_reboot_pending = true;
        return str + strlen("$n58_reboot$");
    }

    return NULL;
}

/* ---- UART receive: frame reassembly ----
 * A UART read can end in the middle of a frame (configuration frames are several hundred
 * bytes), so bytes are collected here and a frame is dispatched only once its closing '$'
 * has arrived. Frames: "$name$" for commands without payload, "$name$<json>$" otherwise. */
#define UART_RX_BUF_MAX 2048
#define UART_RX_STALE_MS 1500 /* an unfinished frame older than this is dropped */

static char s_rx[UART_RX_BUF_MAX + 1];
static int s_rx_len = 0;
static int64 s_rx_last_ms = 0;

/* 1 = frame has a payload, 0 = bare command or unknown name (consume only "$name$") */
static int rx_cmd_has_payload(const char *name, int len)
{
    static const char *const payload_cmds[] = {"config_mqtt_data", "hello", "hello_ack", "cfg_mqtt"};
    size_t i;
    for (i = 0; i < sizeof(payload_cmds) / sizeof(payload_cmds[0]); i++)
    {
        if ((int)strlen(payload_cmds[i]) == len && memcmp(payload_cmds[i], name, (size_t)len) == 0)
            return 1;
    }
    return 0;
}

/* Length of the complete frame at p (p[0] == '$'), or 0 while it is still incomplete */
static int rx_frame_len(const char *p, int avail)
{
    int i = 1;
    int j;

    while (i < avail && p[i] != '$')
        i++;
    if (i >= avail)
        return 0; /* name not finished */
    if (!rx_cmd_has_payload(p + 1, i - 1))
        return i + 1;
    j = i + 1;
    while (j < avail && p[j] != '$')
        j++;
    if (j >= avail)
        return 0; /* payload not finished */
    return j + 1;
}

static bool rx_contains(const char *buf, uint32_t len, const char *needle)
{
    size_t nl = strlen(needle);
    uint32_t i;
    if (len < nl)
        return false;
    for (i = 0; i + nl <= len; i++)
    {
        if (memcmp(buf + i, needle, nl) == 0)
            return true;
    }
    return false;
}

void uart_recv_handle(const char *str, uint32_t length)
{
    int64 now = hs_now_ms();
    int off = 0;

    /* The MQTT configuration carries the broker password: keep it out of the USB log */
    if (rx_contains(str, length, "$cfg_mqtt$"))
        nwy_ext_echo("\r\nESP UART RX (%u bytes): [configuration frame, credentials not logged]",
                     (unsigned)length);
    else
        nwy_ext_echo("\r\nESP UART RX (%u bytes): %.*s", (unsigned)length, (int)length, str);

    if (s_rx_len > 0 && (now - s_rx_last_ms) > UART_RX_STALE_MS)
    {
        nwy_ext_echo("\r\nESP UART: dropping stale partial frame (%d bytes)", s_rx_len);
        s_rx_len = 0;
    }
    if (length > UART_RX_BUF_MAX)
    {
        nwy_ext_echo("\r\nESP UART: chunk of %u bytes exceeds the %d byte buffer, dropped",
                     (unsigned)length, UART_RX_BUF_MAX);
        s_rx_len = 0;
        return;
    }
    if ((int)length > UART_RX_BUF_MAX - s_rx_len)
    {
        nwy_ext_echo("\r\nESP UART: receive buffer full, dropping %d buffered bytes", s_rx_len);
        s_rx_len = 0;
    }
    memcpy(s_rx + s_rx_len, str, length);
    s_rx_len += (int)length;
    s_rx[s_rx_len] = '\0';
    s_rx_last_ms = now;

    while (off < s_rx_len)
    {
        const char *p;
        int avail;
        int flen;

        while (off < s_rx_len && s_rx[off] != '$') /* skip CR/LF/garbage between frames */
            off++;
        if (off >= s_rx_len)
            break;
        p = s_rx + off;
        avail = s_rx_len - off;
        flen = rx_frame_len(p, avail);
        if (flen == 0)
            break; /* wait for the rest of the frame */
        if (!dispatch_one_command(p))
            nwy_ext_echo("\r\nESP UART: unknown or malformed command ignored");
        off += flen;
    }

    if (off > 0)
    {
        memmove(s_rx, s_rx + off, (size_t)(s_rx_len - off));
        s_rx_len -= off;
        s_rx[s_rx_len] = '\0';
    }
}

void uart_config(void)
{
    STM_UART_flag = nwy_uart_init(STM_UART, 1);
    nwy_uart_set_baud(STM_UART_flag, STM_UART_BAUD);
    nwy_uart_reg_recv_cb(STM_UART_flag, uart_recv_handle);
}

/* ----------------------------- App entry ---------------------------------- */

static void prvThreadEntry(void *param)
{
    nwy_osiEvent_t event;
    (void)param;
    memset(&event, 0, sizeof(event));

    /* Create the shared locks before any other thread exists. Lazy creation in
     * ct_MQTT_connect/nwy_ext_echo races: two threads could each create their own
     * mutex, so nothing was actually serialised (concurrent connects -> rc=-1). */
    if (NULL == echo_mutex)
        echo_mutex = nwy_create_mutex();
    if (NULL == mqtt_mutex)
        mqtt_mutex = nwy_create_mutex();
    if (NULL == uart_tx_mutex)
        uart_tx_mutex = nwy_create_mutex();
    if (NULL == q_mutex)
        q_mutex = nwy_create_mutex();
    if (NULL == cfg_mutex)
        cfg_mutex = nwy_create_mutex();

    nwy_usb_serial_reg_recv_cb(nwy_ext_sio_data_cb);
    nwy_sdk_at_parameter_init();
    nwy_ext_init_unsol_reg();
    nwy_sleep(2000);

    nwy_ext_echo("\r\nSatvam-WD-N58\r\nBUILD APP VERSION IS %s %s\n",
                 APP_VERSION, APP_BUILD_TIME);
    uart_config();
    hs_task_init(); /* handshake with the ESP starts now, in parallel with the modem bring-up */
    nwy_boot_causes_test();
    ntp_task_init();
    modem_link_task_init();

    sim_check();

    {
        /* Wait briefly for PDP if the SIM path already started the data call */
        int wait;
        for (wait = 0; wait < 30 && !nwy_ext_check_data_connect(); wait++)
            nwy_sleep(500);
        network_data_ready = (nwy_ext_check_data_connect() != 0);
        if (!network_data_ready)
            nwy_ext_echo("\r\n[NET] PDP not ready yet, MQTT starts once the data call is up");
    }

    /* MQTT is started by modem_link_task, only after the ESP has delivered its configuration
     * (see the handshake section). */

    while (1)
    {
        nwy_wait_thead_event(g_app_thread, &event, 0);
    }
    nwy_exit_thread();
}

int appimg_enter(void *param)
{
    (void)param;
    sprintf(version, "\"%s\"", APP_VERSION);
    sprintf(APP_BUILD_TIME, "\"%s,%s\"", __DATE__, __TIME__);
    OSI_LOGI(0, "appimg_enter ...");
    if (false == nwy_app_version(version, APP_BUILD_TIME))
    {
        OSI_LOGI(0, "app set version fail");
        return 0;
    }
    g_app_thread = nwy_create_thread("mythread", prvThreadEntry, NULL,
                                     NWY_OSI_PRIORITY_NORMAL, 1024 * 10, 16);
    return 0;
}

void appimg_exit(void)
{
    OSI_LOGI(0, "application image exit");
}
