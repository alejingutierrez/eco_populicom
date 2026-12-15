'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { track } from '@/lib/analytics';
import {
  App, Alert, Button, Card, Form, Input, Layout, Modal, Select, Space, Table, Tag, Typography,
} from 'antd';
import { ArrowLeftOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';

const { Header, Content } = Layout;
const { Title, Text } = Typography;

/**
 * Configuración → Nombramientos (COR-08).
 *
 * Dar de alta un nombramiento hace que el sistema envíe, en el siguiente
 * barrido de la hora en punto, el correo «[Nombramiento]» con cómo se está
 * recibiendo. Antes el alta solo se hacía por SQL. La pantalla pide
 * confirmación porque es un correo al cliente, y deja borrar el alta mientras
 * siga pendiente.
 */

interface Agency { id: string; slug: string; name: string; }
interface Appointment {
  id: string;
  personName: string;
  position: string;
  predecessor: string | null;
  announcedOn: string;
  coverageStart: string;
  recipients: string[] | null;
  notes: string | null;
  notifiedAt: string | null;
  createdAt: string;
}
interface FormValues {
  personName: string;
  position: string;
  predecessor?: string;
  announcedOn: string;
  coverageStart?: string;
  recipients?: string[];
  notes?: string;
}

const TZ = 'America/Puerto_Rico';
const todayYmd = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const fmtDay = (ymd: string): string =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString('es-PR', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const fmtStamp = (iso: string): string =>
  new Date(iso).toLocaleString('es-PR', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function AppointmentsSettingsPage() {
  const { message } = App.useApp();
  const [modal, modalHolder] = Modal.useModal();
  const isEmbedded = useSearchParams()?.get('embed') === '1';
  const [form] = Form.useForm<FormValues>();
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [agencySlug, setAgencySlug] = useState<string>('');
  const [rows, setRows] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const data = await (await fetch('/api/agencies')).json();
        if (Array.isArray(data.agencies) && data.agencies.length) {
          setAgencies(data.agencies);
          // Dentro del panel se parte de la agencia activa del dashboard.
          let active = '';
          try { active = window.localStorage.getItem('eco.agency') ?? ''; } catch { /* sin acceso */ }
          const list = data.agencies as Agency[];
          setAgencySlug((list.find((a) => a.slug === active) ?? list[0]).slug);
        }
      } catch (err) {
        console.error('load agencies failed', err);
      }
    })();
  }, []);

  const load = useCallback(async (slug: string) => {
    if (!slug) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/reports/appointments?agencySlug=${encodeURIComponent(slug)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'error');
      setRows(data.appointments ?? []);
    } catch (err: any) {
      message.error(`No se pudieron cargar los nombramientos: ${err?.message ?? err}`);
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(agencySlug); }, [agencySlug, load]);

  const agencyName = agencies.find((a) => a.slug === agencySlug)?.name ?? agencySlug;

  const create = useCallback(async (values: FormValues) => {
    setSaving(true);
    try {
      const res = await fetch('/api/reports/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agencySlug, ...values, recipients: values.recipients?.length ? values.recipients : null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(Array.isArray(data.details) ? data.details.join(' ') : (data.error ?? 'error'));
      track('appointment_create', { target_agency: agencySlug });
      message.success('Nombramiento registrado. El correo sale en la próxima hora en punto.');
      form.resetFields();
      load(agencySlug);
    } catch (err: any) {
      message.error(`No se pudo registrar: ${err?.message ?? err}`);
    } finally {
      setSaving(false);
    }
  }, [agencySlug, form, load, message]);

  const confirmCreate = useCallback((values: FormValues) => {
    const to = values.recipients?.length
      ? `a ${values.recipients.length} ${values.recipients.length === 1 ? 'dirección' : 'direcciones'}`
      : `a los usuarios activos de ${agencyName}`;
    modal.confirm({
      title: 'Esto envía un correo al cliente',
      content: `Al registrar el nombramiento de ${values.personName}, el sistema envía el correo «Nombramiento» ${to} en la próxima hora en punto. Mientras no haya salido, puedes borrarlo desde la lista.`,
      okText: 'Registrar y enviar',
      cancelText: 'Cancelar',
      onOk: () => create(values),
    });
  }, [agencyName, create, modal]);

  const remove = useCallback((row: Appointment) => {
    modal.confirm({
      title: `¿Borrar el nombramiento de ${row.personName}?`,
      content: 'Todavía no se ha enviado el correo. Si lo borras, no se envía.',
      okText: 'Borrar',
      okButtonProps: { danger: true },
      cancelText: 'Cancelar',
      onOk: async () => {
        const res = await fetch(`/api/reports/appointments?agencySlug=${encodeURIComponent(agencySlug)}&id=${row.id}`, { method: 'DELETE' });
        if (res.ok) message.success('Nombramiento borrado; no se enviará el correo.');
        else if (res.status === 409) message.warning('Ya no se puede borrar: el correo ya salió.');
        else message.error('No se pudo borrar.');
        load(agencySlug);
      },
    });
  }, [agencySlug, load, message, modal]);

  return (
    <Layout style={{ minHeight: isEmbedded ? 'auto' : '100vh', background: isEmbedded ? 'transparent' : 'var(--bg)' }}>
      {modalHolder}
      {!isEmbedded && (
        <Header style={{ background: 'var(--canvas)', borderBottom: '1px solid var(--hairline)', padding: '0 28px', display: 'flex', alignItems: 'center', gap: 16 }}>
          <Link href="/dashboard" style={{ color: 'var(--text-2)', textDecoration: 'none', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ArrowLeftOutlined /> Panel
          </Link>
          <Title level={4} style={{ margin: 0, color: 'var(--text)' }}>Configuración · Nombramientos</Title>
        </Header>
      )}
      <Content style={{ padding: isEmbedded ? '16px' : '28px', maxWidth: isEmbedded ? '100%' : 960, margin: '0 auto', width: '100%' }}>
        <Space direction="vertical" size={isEmbedded ? 16 : 24} style={{ width: '100%' }}>
          <Card title="Agencia" size="small">
            <Select
              style={{ width: '100%', maxWidth: 460 }}
              value={agencySlug || undefined}
              onChange={setAgencySlug}
              options={agencies.map((a) => ({ value: a.slug, label: `${a.name} (${a.slug})` }))}
              loading={!agencies.length}
              placeholder="Selecciona una agencia"
            />
          </Card>

          <Card title="Registrar un nombramiento" size="small">
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
              message="Registra solo nombramientos confirmados"
              description="Al registrarlo, el sistema envía un correo con cómo se está recibiendo el nombramiento. Sale una sola vez, en la próxima hora en punto, sin esperar al Diario."
            />
            <Form<FormValues>
              form={form}
              layout="vertical"
              onFinish={confirmCreate}
              initialValues={{ announcedOn: todayYmd(), recipients: [] }}
              disabled={!agencySlug}
            >
              <Form.Item name="personName" label="Persona nombrada" extra="Como la nombra la prensa."
                rules={[{ required: true, whitespace: true, min: 3, message: 'Escribe el nombre de la persona' }]}>
                <Input maxLength={255} placeholder="Nombre y apellidos" />
              </Form.Item>
              <Form.Item name="position" label="Cargo que asume"
                rules={[{ required: true, whitespace: true, min: 3, message: 'Escribe el cargo' }]}>
                <Input maxLength={255} placeholder="Por ejemplo: Secretaria de la Gobernación" />
              </Form.Item>
              <Form.Item name="predecessor" label="A quién sustituye (opcional)">
                <Input maxLength={255} />
              </Form.Item>
              <Space size={16} wrap align="start">
                <Form.Item name="announcedOn" label="Fecha del nombramiento"
                  rules={[{ required: true, message: 'Indica la fecha' }]}>
                  <Input type="date" max={todayYmd()} style={{ width: 200 }} />
                </Form.Item>
                <Form.Item name="coverageStart" label="El resumen empieza el (opcional)"
                  extra="Déjalo vacío para empezar el día del nombramiento. Úsalo si la conversación arrancó antes del anuncio.">
                  <Input type="date" max={todayYmd()} style={{ width: 200 }} />
                </Form.Item>
              </Space>
              <Form.Item name="recipients" label="Destinatarios (opcional)"
                extra="Vacío = los usuarios activos de la agencia. Escribe una dirección y pulsa Enter para enviar solo a esas."
                rules={[{
                  validator: async (_, list: string[] | undefined) => {
                    const bad = (list ?? []).filter((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim()));
                    if (bad.length) throw new Error(`Direcciones mal escritas: ${bad.join(', ')}`);
                  },
                }]}>
                <Select mode="tags" tokenSeparators={[',', ' ', ';']} open={false} placeholder="nombre@agencia.pr.gov" />
              </Form.Item>
              <Form.Item name="notes" label="Contexto (opcional)" extra="Se muestra en la ficha del correo y orienta el resumen.">
                <Input.TextArea rows={3} maxLength={2000} showCount />
              </Form.Item>
              <Button type="primary" htmlType="submit" icon={<PlusOutlined />} loading={saving}>
                Registrar nombramiento
              </Button>
            </Form>
          </Card>

          <Card title="Nombramientos registrados" size="small">
            <Table<Appointment>
              size="small"
              rowKey="id"
              loading={loading}
              pagination={false}
              dataSource={rows}
              locale={{ emptyText: 'Esta agencia no tiene nombramientos registrados.' }}
              columns={[
                {
                  title: 'Persona y cargo',
                  render: (_, r) => (
                    <Space direction="vertical" size={0}>
                      <Text strong>{r.personName}</Text>
                      <Text type="secondary">{r.position}{r.predecessor ? ` · sustituye a ${r.predecessor}` : ''}</Text>
                    </Space>
                  ),
                },
                { title: 'Nombramiento', dataIndex: 'announcedOn', render: (v: string) => fmtDay(v) },
                {
                  title: 'Correo',
                  render: (_, r) => r.notifiedAt
                    ? <Tag color="green">enviado el {fmtStamp(r.notifiedAt)}</Tag>
                    : <Tag color="gold">pendiente: sale en la próxima hora</Tag>,
                },
                {
                  title: '',
                  width: 60,
                  render: (_, r) => r.notifiedAt ? null : (
                    <Button type="text" danger icon={<DeleteOutlined />} aria-label={`Borrar el nombramiento de ${r.personName}`} onClick={() => remove(r)} />
                  ),
                },
              ]}
            />
          </Card>
        </Space>
      </Content>
    </Layout>
  );
}
