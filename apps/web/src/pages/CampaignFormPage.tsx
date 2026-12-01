import {
  ADVERTISING_WINDOW,
  type CampaignDto,
  type CampaignInput,
  type ConnectInstanceDto,
  type DispositionDto,
} from '@crm/shared';
import { Alert, App, Button, Card, Checkbox, Col, Form, Input, InputNumber, Radio, Row, Select, Space, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { MODE_LABEL, PURPOSE_LABEL } from './CampaignsPage';

const DAYS = [
  { value: 1, label: 'T2' },
  { value: 2, label: 'T3' },
  { value: 3, label: 'T4' },
  { value: 4, label: 'T5' },
  { value: 5, label: 'T6' },
  { value: 6, label: 'T7' },
  { value: 7, label: 'CN' },
];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const DEFAULTS: CampaignInput = {
  name: '',
  purpose: 'service',
  mode: 'preview',
  description: null,
  script: null,
  connectInstanceId: null,
  queueId: null,
  contactFlowId: null,
  sourcePhone: null,
  windowStart: ADVERTISING_WINDOW.start,
  windowEnd: ADVERTISING_WINDOW.end,
  callDays: [1, 2, 3, 4, 5],
  maxAttempts: 3,
  retryDelayMinutes: 120,
  retryDispositionCodes: ['NO_ANSWER', 'FOLLOW_UP'],
  dialRatio: 1,
};

/** Create (/campaigns/new) or edit (/campaigns/:id/edit) an outbound campaign. */
export function CampaignFormPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [form] = Form.useForm<CampaignInput>();
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const [instances, setInstances] = useState<ConnectInstanceDto[]>([]);
  const [dispositions, setDispositions] = useState<DispositionDto[]>([]);
  const purpose = Form.useWatch('purpose', form);
  const mode = Form.useWatch('mode', form);
  const instanceId = Form.useWatch('connectInstanceId', form);

  useEffect(() => {
    api<ConnectInstanceDto[]>('/connect-instances').then(setInstances).catch(() => setInstances([]));
    api<DispositionDto[]>('/dispositions').then(setDispositions).catch(() => setDispositions([]));
    if (!id) {
      form.setFieldsValue(DEFAULTS);
      return;
    }
    api<CampaignDto>(`/campaigns/${id}`)
      .then((c) => form.setFieldsValue(c))
      .catch((e) => message.error(describeError(e)))
      .finally(() => setLoading(false));
  }, [id, form, message]);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const body: CampaignInput = {
        ...DEFAULTS,
        ...v,
        connectInstanceId: v.connectInstanceId ?? null,
        queueId: v.queueId || null,
        contactFlowId: v.contactFlowId || null,
        sourcePhone: v.sourcePhone || null,
      };
      const saved = await api<CampaignDto>(id ? `/campaigns/${id}` : '/campaigns', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      message.success('Đã lưu chiến dịch');
      navigate(`/campaigns/${saved.id}`);
    } catch (e) {
      message.error(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Spin />;
  const advertising = purpose === 'advertising';
  const withinAdWindow = (v: string, edge: 'start' | 'end') =>
    !advertising || (edge === 'start' ? v >= ADVERTISING_WINDOW.start : v <= ADVERTISING_WINDOW.end);

  return (
    <Card title={id ? 'Sửa chiến dịch' : 'Tạo chiến dịch gọi ra'} style={{ maxWidth: 900 }}>
      <Form form={form} layout="vertical" onFinish={() => void save()}>
        <Form.Item name="name" label="Tên chiến dịch" rules={[{ required: true, whitespace: true }]}>
          <Input maxLength={200} />
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="purpose" label="Mục đích" rules={[{ required: true }]}>
              <Radio.Group
                options={Object.entries(PURPOSE_LABEL).map(([value, label]) => ({ value, label }))}
                optionType="button"
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="mode" label="Cách quay số" rules={[{ required: true }]}>
              <Radio.Group options={Object.entries(MODE_LABEL).map(([value, label]) => ({ value, label }))} optionType="button" />
            </Form.Item>
          </Col>
        </Row>
        {advertising && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="Nghị định 91/2020/NĐ-CP về cuộc gọi quảng cáo"
            description={`Chỉ gọi trong khung ${ADVERTISING_WINDOW.start}–${ADVERTISING_WINDOW.end}, mỗi số tối đa 1 cuộc quảng cáo trong 24 giờ (tính trên mọi chiến dịch), không gọi số trong danh sách DNC và chỉ gọi khách đã đồng ý nhận quảng cáo. Hệ thống tự áp dụng giờ gọi, giới hạn 24 giờ và DNC; việc có sự đồng ý của khách là trách nhiệm của đơn vị.`}
          />
        )}

        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Form.Item
              name="windowStart"
              label="Gọi từ"
              rules={[
                { required: true, pattern: HHMM, message: 'HH:MM' },
                { validator: (_, v: string) => (withinAdWindow(v, 'start') ? Promise.resolve() : Promise.reject(new Error(`Không sớm hơn ${ADVERTISING_WINDOW.start}`))) },
              ]}
            >
              <Input placeholder="08:00" />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item
              name="windowEnd"
              label="Đến"
              rules={[
                { required: true, pattern: HHMM, message: 'HH:MM' },
                { validator: (_, v: string) => (withinAdWindow(v, 'end') ? Promise.resolve() : Promise.reject(new Error(`Không muộn hơn ${ADVERTISING_WINDOW.end}`))) },
              ]}
            >
              <Input placeholder="17:00" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="callDays" label="Ngày gọi" rules={[{ required: true, type: 'array', min: 1 }]}>
              <Checkbox.Group options={DAYS} />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col xs={12} md={6}>
            <Form.Item name="maxAttempts" label="Số lần gọi tối đa" rules={[{ required: true }]}>
              <InputNumber min={1} max={10} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item
              name="retryDelayMinutes"
              label="Gọi lại sau (phút)"
              rules={[{ required: true }]}
              extra={advertising ? 'Quảng cáo: thực tế không dưới 24 giờ' : undefined}
            >
              <InputNumber min={5} max={10080} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name="retryDispositionCodes"
              label="Kết quả cần gọi lại"
              extra="Khi agent chọn các kết quả này, khách được xếp gọi lại. Không nghe máy, máy bận, lỗi luôn được gọi lại."
            >
              <Select
                mode="multiple"
                options={dispositions.filter((d) => d.active).map((d) => ({ value: d.code, label: d.label }))}
              />
            </Form.Item>
          </Col>
        </Row>

        {mode === 'progressive' && (
          <Card size="small" type="inner" title="Amazon Connect (gọi tự động)" style={{ marginBottom: 16 }}>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="connectInstanceId"
                  label="Instance"
                  extra={instances.length === 0 ? 'Chưa có instance: chiến dịch chỉ chạy được ở chế độ giả lập.' : undefined}
                >
                  <Select allowClear options={instances.map((i) => ({ value: i.id, label: i.name }))} placeholder="Giả lập" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item name="dialRatio" label="Số cuộc gọi / agent rảnh" extra="1 = an toàn, không có khách phải chờ agent">
                  <InputNumber min={1} max={3} step={0.1} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            {instanceId && (
              <Row gutter={16}>
                <Col xs={24} md={8}>
                  <Form.Item name="queueId" label="Queue ID" rules={[{ required: true, message: 'Bắt buộc với instance thật' }]}>
                    <Input placeholder="ID hàng chờ của chiến dịch" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item name="contactFlowId" label="Contact flow ID" rules={[{ required: true, message: 'Bắt buộc' }]}>
                    <Input placeholder="Flow gọi ra (outbound)" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="sourcePhone"
                    label="Số hiển thị"
                    rules={[{ required: true, pattern: /^\+[1-9]\d{6,14}$/, message: 'Dạng E.164, ví dụ +842873001234' }]}
                  >
                    <Input placeholder="+8428..." />
                  </Form.Item>
                </Col>
              </Row>
            )}
          </Card>
        )}

        <Form.Item name="script" label="Kịch bản cho agent" extra="Hiện trong softphone khi gọi khách của chiến dịch.">
          <Input.TextArea rows={6} maxLength={10000} />
        </Form.Item>
        <Form.Item name="description" label="Mô tả nội bộ">
          <Input.TextArea rows={2} maxLength={2000} />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={saving}>
            Lưu
          </Button>
          <Button onClick={() => navigate(id ? `/campaigns/${id}` : '/campaigns')}>Hủy</Button>
        </Space>
      </Form>
    </Card>
  );
}
