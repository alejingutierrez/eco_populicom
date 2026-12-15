'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { track } from '@/lib/analytics';
import {
  App,
  Alert,
  Badge,
  Button,
  Card,
  Form,
  Input,
  Layout,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Divider,
} from 'antd';
import { ArrowLeftOutlined, CheckCircleOutlined, CloseCircleOutlined, SendOutlined, SaveOutlined, InfoCircleOutlined } from '@ant-design/icons';
// Subpath, NO el barrel: esta es una página cliente y `@eco/shared` re-exporta
// todos los prompts y renderers de correo, que acabarían en el bundle del
// navegador sin que nadie los use. chrome.ts es autocontenido (sus únicos
// imports son de tipo, y se borran al compilar).
import { EMAIL_KIND_META, kindFromTemplateKey, type EmailKind } from '@eco/shared/src/email/chrome';

const { Header, Content } = Layout;
const { Title, Text } = Typography;

/** Color del Tag de AntD por tipo de correo (la paleta hex del chrome es para
 *  el correo; aquí usamos los presets de AntD del resto del panel). */
const HISTORY_KIND_COLOR: Record<EmailKind, string> = {
  daily: 'blue',
  weekly: 'geekblue',
  appointment: 'purple',
  alert: 'orange',
  crisis: 'red',
  welcome: 'cyan',
};

interface Agency { id: string; slug: string; name: string; }
interface ReportConfig {
  agencyId: string;
  isActive: boolean;
  sendHourLocal: number;
  timezone: string;
  templateKey: string;
  recipients: string[];
  /** Lista propia del Semanal; null = va a la lista del Diario. */
  weeklyRecipients?: string[] | null;
  /** Solo del formulario: interruptor «mismas personas» (no se guarda). */
  weeklySameAsDaily?: boolean;
  fromEmail: string;
  fromName: string;
  /** Correo semanal comparativo (viernes por default). */
  weeklyEnabled: boolean;
  /** Día local de envío del semanal — convención JS getDay (0=dom … 6=sáb). */
  weeklySendDow: number;
  /** Hora local (0–23) del semanal, independiente del diario. */
  weeklySendHourLocal: number;
  updatedAt?: string;
}
interface HistoryEntry {
  id: string;
  sentAt: string;
  recipients: string[];
  fromEmail: string;
  templateKey: string;
  trigger: string;
  status: string;
  messageId: string | null;
  error: string | null;
  stats: { negative: number; neutral: number; positive: number; total: number } | null;
}

/** COR-08: direcciones de la agencia a las que el correo ya no les llega. */
interface DeliveryProblem { email: string; reason: 'bounce' | 'complaint'; lastUpdateAt: string | null; }
interface DeliveryState {
  /** false = todavía no se ha revisado nunca: no se puede decir «sin rebotes». */
  checked: boolean;
  lastSync: { at: string; ok: boolean; error: string | null } | null;
  problems: DeliveryProblem[];
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({
  value: h,
  label: `${String(h).padStart(2, '0')}:00`,
}));

const TIMEZONE_OPTIONS = [
  { value: 'America/Puerto_Rico', label: 'San Juan · Puerto Rico (AST, UTC-4 sin DST)' },
  { value: 'America/Bogota', label: 'Bogotá · Colombia (UTC-5, sin DST)' },
  { value: 'America/New_York', label: 'New York (UTC-5/-4 con DST)' },
  { value: 'America/Mexico_City', label: 'Ciudad de México (UTC-6/-5 con DST)' },
  { value: 'America/Lima', label: 'Lima · Perú (UTC-5, sin DST)' },
  { value: 'America/Santiago', label: 'Santiago · Chile' },
  { value: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires · Argentina (UTC-3)' },
  { value: 'UTC', label: 'UTC' },
];

const TEMPLATE_OPTIONS = [
  { value: 'daily-sentiment-summary', label: 'Reporte diario (ventana de 7 días)' },
];

const DOW_OPTIONS = [
  { value: 5, label: 'Viernes' },
  { value: 1, label: 'Lunes' },
  { value: 2, label: 'Martes' },
  { value: 3, label: 'Miércoles' },
  { value: 4, label: 'Jueves' },
  { value: 6, label: 'Sábado' },
  { value: 0, label: 'Domingo' },
];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ReportsSettingsPage() {
  const { message } = App.useApp();
  const searchParams = useSearchParams();
  // Modo embebido: cuando esta página se carga dentro de un iframe (por
  // ejemplo, desde la pestaña "Reportes" del AlertsScreen del prototype),
  // ocultamos el header propio y dejamos que el contenedor padre maneje la
  // navegación. Toggle vía ?embed=1.
  const isEmbedded = searchParams?.get('embed') === '1';
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [selectedAgencySlug, setSelectedAgencySlug] = useState<string>('ddecpr');
  const [config, setConfig] = useState<ReportConfig | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [delivery, setDelivery] = useState<DeliveryState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  // Fetch agencies once
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/agencies');
        const data = await res.json();
        if (Array.isArray(data.agencies)) {
          setAgencies(data.agencies);
          const ddec = (data.agencies as Agency[]).find((a) => a.slug === 'ddecpr');
          if (ddec) setSelectedAgencySlug(ddec.slug);
        }
      } catch (err) {
        console.error('load agencies failed', err);
      }
    })();
  }, []);

  const loadConfigAndHistory = useCallback(async (agencySlug: string) => {
    setLoading(true);
    try {
      const [cfgRes, histRes] = await Promise.all([
        fetch(`/api/reports/config?agencySlug=${encodeURIComponent(agencySlug)}`),
        fetch(`/api/reports/history?agencySlug=${encodeURIComponent(agencySlug)}&limit=14`),
      ]);
      const cfgData = await cfgRes.json();
      const histData = await histRes.json();
      if (!cfgRes.ok) throw new Error(cfgData.error ?? 'error loading config');
      setConfig(cfgData.config ?? null);
      setHistory(histData.history ?? []);
      // El estado de entrega es aparte: si falla, la configuración se edita igual.
      setDelivery(null);
      fetch(`/api/reports/delivery?agencySlug=${encodeURIComponent(agencySlug)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setDelivery(d && Array.isArray(d.problems) ? d : null))
        .catch(() => setDelivery(null));
    } catch (err: any) {
      message.error(`No se pudo cargar la configuración: ${err?.message ?? err}`);
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { loadConfigAndHistory(selectedAgencySlug); }, [selectedAgencySlug, loadConfigAndHistory]);

  const handleSave = useCallback(async (values: ReportConfig) => {
    const { weeklySameAsDaily = true, ...rest } = values;
    setSaving(true);
    try {
      const res = await fetch('/api/reports/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agencySlug: selectedAgencySlug,
          ...rest,
          // Interruptor encendido = sin lista propia (null): el Semanal sigue a la del Diario.
          weeklyRecipients: weeklySameAsDaily ? null : (rest.weeklyRecipients ?? []),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const detail = Array.isArray(data.details) ? data.details.join(' · ') : (data.error ?? 'error');
        throw new Error(detail);
      }
      setConfig(data.config);
      track('report_settings_save', { target_agency: selectedAgencySlug, recipients_count: values.recipients?.length ?? 0 });
      message.success('Configuración guardada');
    } catch (err: any) {
      message.error(`No se pudo guardar: ${err?.message ?? err}`);
    } finally {
      setSaving(false);
    }
  }, [selectedAgencySlug, message]);

  const handleSendTest = useCallback(async (reportType: 'daily' | 'weekly' = 'daily') => {
    const list = reportType === 'weekly' && Array.isArray(config?.weeklyRecipients) ? config!.weeklyRecipients! : (config?.recipients ?? []);
    if (!config || !list.length) {
      message.warning(reportType === 'weekly' ? 'El Semanal no tiene destinatarios guardados' : 'Añade al menos un destinatario antes de enviar una prueba');
      return;
    }
    setSendingTest(true);
    try {
      const res = await fetch('/api/reports/send-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agencySlug: selectedAgencySlug, reportType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'error');
      const r = data.result;
      track('report_test_send', { report_type: reportType, result_status: r?.status ?? 'unknown' });
      if (r?.status === 'sent') {
        message.success(`Enviado (messageId: ${r.messageId?.slice(0, 16)}…)`);
      } else if (r?.status === 'no_data') {
        message.warning('No hay menciones en los últimos 7 días para generar el reporte');
      } else {
        message.info(`Resultado: ${r?.status ?? 'desconocido'}`);
      }
      // refrescar histórico
      loadConfigAndHistory(selectedAgencySlug);
    } catch (err: any) {
      message.error(`Envío de prueba falló: ${err?.message ?? err}`);
    } finally {
      setSendingTest(false);
    }
  }, [config, selectedAgencySlug, message, loadConfigAndHistory]);

  // Cuando viene embebido (?embed=1), eliminamos el header de página para que el
  // AlertsScreen del prototype pueda contenerlo sin dobles bordes ni encabezados
  // duplicados. El padding NO se elimina: se iguala a los 16 px de `.card-bd`,
  // que es la caja que contiene el iframe. Con '12px 4px 4px 4px' el primer
  // control arrancaba 12 px a la izquierda del título de la card.
  const layoutBg = isEmbedded ? 'transparent' : 'var(--bg)';
  const contentPadding = isEmbedded ? '16px' : '28px';
  const contentMaxWidth = isEmbedded ? '100%' : 960;

  return (
    <Layout style={{ minHeight: isEmbedded ? 'auto' : '100vh', background: layoutBg }}>
      {!isEmbedded && (
        <Header style={{ background: 'var(--canvas)', borderBottom: '1px solid var(--hairline)', padding: '0 28px', display: 'flex', alignItems: 'center', gap: 16 }}>
          <Link href="/dashboard" style={{ color: 'var(--text-2)', textDecoration: 'none', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ArrowLeftOutlined /> Panel
          </Link>
          <Title level={4} style={{ margin: 0, color: 'var(--text)' }}>Configuración · Reportes por correo</Title>
        </Header>
      )}
      <Content style={{ padding: contentPadding, maxWidth: contentMaxWidth, margin: '0 auto', width: '100%' }}>
        <Space direction="vertical" size={isEmbedded ? 16 : 24} style={{ width: '100%' }}>
          {!isEmbedded && (
            <Alert
              type="info"
              showIcon
              icon={<InfoCircleOutlined />}
              message="Solo administradores pueden editar esta configuración"
              description="El reporte diario se envía todos los días a la hora local configurada; el resumen semanal comparativo, solo el día elegido (viernes por default) a su propia hora (3:00 PM por default)."
            />
          )}

          <Card title="Agencia" size="small">
            <Select
              style={{ width: '100%', maxWidth: 460 }}
              value={selectedAgencySlug}
              onChange={setSelectedAgencySlug}
              options={agencies.map((a) => ({ value: a.slug, label: `${a.name} (${a.slug})` }))}
              loading={!agencies.length}
              placeholder="Selecciona una agencia"
            />
          </Card>

          <ConfigForm
            key={selectedAgencySlug + (config?.updatedAt ?? 'new')}
            initial={config}
            loading={loading}
            onSave={handleSave}
            onSendTest={handleSendTest}
            saving={saving}
            sendingTest={sendingTest}
          />

          <Card title="Estado de entrega" size="small">
            <DeliveryPanel state={delivery} />
          </Card>

          <Card title="Histórico de envíos (últimos 14)" size="small">
            <HistoryTable rows={history} />
          </Card>
        </Space>
      </Content>
    </Layout>
  );
}

// =========================================================
// Estado de entrega (COR-08)
// =========================================================
const fmtDeliveryDate = (iso: string | null): string => {
  if (!iso) return 'fecha desconocida';
  return new Date(iso).toLocaleString('es-PR', { timeZone: 'America/Puerto_Rico', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

function DeliveryPanel({ state }: { state: DeliveryState | null }) {
  if (!state) return <Text type="secondary">No se pudo consultar el estado de entrega.</Text>;
  if (!state.checked) {
    return <Text type="secondary">Todavía no hay una revisión de rebotes. Se hace sola cada hora.</Text>;
  }
  const sync = state.lastSync;
  const footer = sync ? (
    <Text type="secondary" style={{ fontSize: 12 }}>
      {sync.ok ? `Revisado el ${fmtDeliveryDate(sync.at)}.` : `La última revisión (${fmtDeliveryDate(sync.at)}) falló; se muestra lo último que se supo.`}
    </Text>
  ) : null;
  if (!state.problems.length) {
    return (
      <Space direction="vertical" size={4}>
        <Text><CheckCircleOutlined style={{ color: 'var(--positive, #1F8A4C)' }} /> Ninguna dirección de esta agencia ha rebotado ni ha marcado un correo como spam.</Text>
        {footer}
      </Space>
    );
  }
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="warning"
        showIcon
        message={state.problems.length === 1 ? 'Hay 1 dirección que ya no recibe los correos' : `Hay ${state.problems.length} direcciones que ya no reciben los correos`}
        description="El servicio de correo dejó de entregarles después de un rebote definitivo o una queja. Revisa que la dirección esté bien escrita o quítala de la lista."
      />
      <Table<DeliveryProblem>
        size="small"
        rowKey="email"
        pagination={false}
        dataSource={state.problems}
        columns={[
          { title: 'Dirección', dataIndex: 'email' },
          {
            title: 'Qué pasó',
            dataIndex: 'reason',
            render: (r: DeliveryProblem['reason']) => r === 'complaint'
              ? <Tag color="red">marcó spam</Tag>
              : <Tag color="orange">rebotó</Tag>,
          },
          { title: 'Desde', dataIndex: 'lastUpdateAt', render: (v: string | null) => fmtDeliveryDate(v) },
        ]}
      />
      {footer}
    </Space>
  );
}

// =========================================================
// Configuración — form
// =========================================================

function ConfigForm({
  initial, loading, onSave, onSendTest, saving, sendingTest,
}: {
  initial: ReportConfig | null;
  loading: boolean;
  saving: boolean;
  sendingTest: boolean;
  onSave: (values: ReportConfig) => void;
  onSendTest: (reportType?: 'daily' | 'weekly') => void;
}) {
  const [form] = Form.useForm<ReportConfig>();
  const defaults: ReportConfig = useMemo(() => withFormFlags(initial ?? {
    agencyId: '',
    isActive: true,
    sendHourLocal: 6,
    timezone: 'America/Puerto_Rico',
    templateKey: 'daily-sentiment-summary',
    recipients: [],
    fromEmail: 'agutierrez@populicom.com',
    fromName: 'Radar by Citizen Echo',
    weeklyEnabled: true,
    weeklySendDow: 5,
    weeklySendHourLocal: 15,
  }), [initial]);

  useEffect(() => { form.setFieldsValue({ ...defaults, weeklyRecipients: defaults.weeklyRecipients ?? [] }); }, [defaults, form]);

  return (
    <Card
      title="Configuración del envío"
      size="small"
      extra={initial?.updatedAt ? (
        <Text type="secondary" style={{ fontSize: 12 }}>Última actualización: {new Date(initial.updatedAt).toLocaleString('es-CO')}</Text>
      ) : null}
    >
      <Form<ReportConfig>
        form={form}
        layout="vertical"
        disabled={loading}
        initialValues={defaults}
        onFinish={onSave}
        requiredMark={false}
      >
        <Form.Item label="Estado" name="isActive" valuePropName="checked">
          <Switch checkedChildren="Activo" unCheckedChildren="Inactivo" />
        </Form.Item>

        <Space size={16} className="eco-form-row" style={{ width: '100%', display: 'flex' }}>
          <Form.Item label="Hora local de envío" name="sendHourLocal" style={{ flex: 1 }} rules={[{ required: true, message: 'Selecciona una hora' }]}>
            <Select options={HOUR_OPTIONS} placeholder="16:00" />
          </Form.Item>
          <Form.Item label="Zona horaria" name="timezone" style={{ flex: 2 }} rules={[{ required: true }]}>
            <Select options={TIMEZONE_OPTIONS} />
          </Form.Item>
        </Space>

        <Form.Item label="Template del correo diario" name="templateKey" rules={[{ required: true }]}>
          <Select options={TEMPLATE_OPTIONS} />
        </Form.Item>

        <Divider plain>Correo semanal (comparativo)</Divider>

        <Space size={16} className="eco-form-row" style={{ width: '100%', display: 'flex' }}>
          <Form.Item
            label="Resumen semanal"
            name="weeklyEnabled"
            valuePropName="checked"
            style={{ flex: 1 }}
            extra="Compara la semana cerrada contra la anterior. Llega además del diario, en su propio horario."
          >
            <Switch checkedChildren="Activo" unCheckedChildren="Inactivo" />
          </Form.Item>
          <Form.Item label="Día de envío" name="weeklySendDow" style={{ flex: 1 }} rules={[{ required: true }]}>
            <Select options={DOW_OPTIONS} />
          </Form.Item>
          <Form.Item label="Hora local del semanal" name="weeklySendHourLocal" style={{ flex: 1 }} rules={[{ required: true }]}>
            <Select options={HOUR_OPTIONS} />
          </Form.Item>
        </Space>

        <Divider plain>Destinatarios y remitente</Divider>

        <Form.Item
          label="Reciben el Diario (hasta 20 correos)"
          name="recipients"
          rules={[
            { required: true, message: 'Añade al menos un destinatario' },
            {
              validator: (_, value: string[]) => {
                if (!value?.length) return Promise.reject(new Error('Añade al menos un destinatario'));
                if (value.length > 20) return Promise.reject(new Error('Máximo 20 destinatarios'));
                for (const e of value) {
                  if (!EMAIL_REGEX.test(e)) return Promise.reject(new Error(`Correo inválido: ${e}`));
                }
                return Promise.resolve();
              },
            },
          ]}
          extra="Presiona Enter después de cada correo para agregarlo."
        >
          <Select
            mode="tags"
            tokenSeparators={[',', ';', ' ']}
            placeholder="usuario@dominio.com"
            open={false}
            suffixIcon={null}
          />
        </Form.Item>

        <Form.Item
          label="El Semanal va a las mismas personas"
          name="weeklySameAsDaily"
          valuePropName="checked"
          extra="Apágalo para dar al Semanal su propia lista."
        >
          <Switch
            onChange={(same) => {
              // Al apagarlo, la lista propia arranca con la del Diario.
              if (!same && !(form.getFieldValue('weeklyRecipients') ?? []).length) {
                form.setFieldValue('weeklyRecipients', form.getFieldValue('recipients') ?? []);
              }
            }}
          />
        </Form.Item>
        <Form.Item noStyle shouldUpdate={(a, b) => a.weeklySameAsDaily !== b.weeklySameAsDaily}>
          {({ getFieldValue }) => getFieldValue('weeklySameAsDaily') === false && (
            <Form.Item
              label="Reciben el Semanal (hasta 20 correos)"
              name="weeklyRecipients"
              rules={[{
                validator: (_, value: string[]) => {
                  if ((value?.length ?? 0) > 20) return Promise.reject(new Error('Máximo 20 destinatarios'));
                  for (const e of value ?? []) {
                    if (!EMAIL_REGEX.test(e)) return Promise.reject(new Error(`Correo inválido: ${e}`));
                  }
                  return Promise.resolve();
                },
              }]}
              extra="Si la dejas vacía, el Semanal no se envía."
            >
              <Select
                mode="tags"
                tokenSeparators={[',', ';', ' ']}
                placeholder="usuario@dominio.com"
                open={false}
                suffixIcon={null}
              />
            </Form.Item>
          )}
        </Form.Item>

        <Space size={16} className="eco-form-row" style={{ width: '100%', display: 'flex' }}>
          <Form.Item label="Nombre del remitente" name="fromName" style={{ flex: 1 }}>
            <Input placeholder="Populicom Radar" />
          </Form.Item>
          <Form.Item label="Correo del remitente" name="fromEmail" style={{ flex: 1 }} rules={[{ type: 'email', message: 'Correo inválido' }]}>
            <Input placeholder="radar@populicom.com" />
          </Form.Item>
        </Space>

        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="Remitentes verificados en SES"
          description="El correo del remitente debe estar verificado en AWS SES. Hoy hay verificado: agutierrez@populicom.com. Para usar otro, primero hay que verificarlo desde la consola de AWS."
        />

        <Space>
          <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving}>Guardar cambios</Button>
          <Button icon={<SendOutlined />} onClick={() => onSendTest('daily')} loading={sendingTest} disabled={saving}>Probar diario</Button>
          <Button icon={<SendOutlined />} onClick={() => onSendTest('weekly')} loading={sendingTest} disabled={saving}>Probar semanal</Button>
        </Space>
      </Form>
    </Card>
  );
}

/** Valores del formulario: el interruptor sale de si hay lista propia del Semanal. */
function withFormFlags(c: ReportConfig): ReportConfig {
  const own = Array.isArray(c.weeklyRecipients);
  return { ...c, weeklySameAsDaily: !own, weeklyRecipients: own ? c.weeklyRecipients : [] };
}

// =========================================================
// Histórico
// =========================================================

function HistoryTable({ rows }: { rows: HistoryEntry[] }) {
  return (
    <Table<HistoryEntry>
      dataSource={rows}
      rowKey="id"
      size="small"
      pagination={false}
      scroll={{ x: 'max-content' }}
      locale={{ emptyText: 'Sin envíos registrados' }}
      columns={[
        {
          title: 'Fecha',
          dataIndex: 'sentAt',
          width: 170,
          render: (v: string) => new Date(v).toLocaleString('es-CO'),
        },
        {
          title: 'Estado',
          dataIndex: 'status',
          width: 130,
          render: (s: string) => <StatusTag status={s} />,
        },
        {
          title: 'Tipo',
          dataIndex: 'templateKey',
          width: 110,
          // El mapeo vive en @eco/shared (TEMPLATE_KEY_TO_KIND): antes era un
          // ternario que etiquetaba como "Diario" TODO lo que no fuera semanal,
          // así que un tipo nuevo se disfrazaba de diario sin avisar.
          render: (k: string) => {
            const kind = kindFromTemplateKey(k);
            if (!kind) return <Tag color="default" title={k}>Desconocido</Tag>;
            return <Tag color={HISTORY_KIND_COLOR[kind]}>{EMAIL_KIND_META[kind].subjectTag}</Tag>;
          },
        },
        {
          title: 'Trigger',
          dataIndex: 'trigger',
          width: 100,
          render: (t: string) => <Tag color="default">{t}</Tag>,
        },
        {
          title: 'Destinatarios',
          dataIndex: 'recipients',
          render: (r: string[]) => r.length ? r.join(', ') : <Text type="secondary">—</Text>,
        },
        {
          title: 'Menciones',
          dataIndex: 'stats',
          width: 140,
          render: (s: HistoryEntry['stats']) => s ? (
            <Space size={4}>
              <Badge color="var(--neg)" /><Text>{s.negative}</Text>
              <Badge color="var(--neu)" /><Text>{s.neutral}</Text>
              <Badge color="var(--pos)" /><Text>{s.positive}</Text>
            </Space>
          ) : <Text type="secondary">—</Text>,
        },
        {
          title: 'Error',
          dataIndex: 'error',
          render: (e: string | null) => e ? <Text type="danger" style={{ fontSize: 11 }}>{e.slice(0, 80)}</Text> : null,
        },
      ]}
    />
  );
}

function StatusTag({ status }: { status: string }) {
  switch (status) {
    case 'sent': return <Tag color="success" icon={<CheckCircleOutlined />}>enviado</Tag>;
    case 'failed': return <Tag color="error" icon={<CloseCircleOutlined />}>falló</Tag>;
    case 'no_data': return <Tag color="warning">sin datos</Tag>;
    case 'no_recipients': return <Tag color="warning">sin destinatarios</Tag>;
    case 'skipped': return <Tag color="default">omitido</Tag>;
    default: return <Tag>{status}</Tag>;
  }
}
