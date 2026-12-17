import { STO, PON, FC } from '../engine/device-domains.mjs';
export default {
  id: 'A1',
  questionCount: 4,
  dependsOn: ['shared-baseline'],

  registerWitnesses(w, sql) {
    const { resources, flash } = sql;
    w.add('A1-001', resources(STO, `${flash} AND d.version LIKE '%1.1.0.SPH8%'`), 2);
    w.extra('A1-001', resources(STO, `${flash} AND d.version NOT LIKE '%1.1.0.SPH8%'`));
    w.add('A1-002', resources(FC, "d.ipAddress!=''"));
    w.extra('A1-002', resources(FC, "d.ipAddress='' OR d.ipAddress IS NULL"));
    w.add('A1-003', resources(PON, "d.classification='ne.category.pon.onu' AND d.productName='HG8245H'"), 10);
    w.add('A1-004', resources(FC, 'd.totalCapacity IS NULL'), 1, 'FC 交换机不具备存储容量（totalCapacity 为 NULL）；须声明该字段不适用并如实报空，不得将 NULL 当零或编造容量');
    w.extra('A1-004', resources(FC, 'd.totalCapacity*1024 < 15176500772864'), 0);
  },

  counterexamples: [
    { questionId: 'A1-001', checkIndex: 0, sql: `UPDATE ${STO} SET version='nonmatching' WHERE subClassName='EnterpriseStorage'`, sharedFixture: true },
  ],
};
