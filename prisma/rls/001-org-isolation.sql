-- GERADO POR scripts/gen-rls-sql.mts — não editar à mão.
--
-- Isolamento multi-empresa no BANCO, não só na aplicação.
--
-- Fail-closed de propósito: sem app.org_id definido, current_org() devolve
-- NULL, a comparação vira NULL e a tabela responde zero linhas. Um caminho
-- que esqueça de abrir o escopo quebra na cara do desenvolvedor em vez de
-- devolver dado de outra empresa em silêncio.
--
-- O papel endurance_app NÃO tem BYPASSRLS e não é dono de nada. Migrações e
-- trabalhos que atravessam empresas de propósito (cron, webhook) continuam
-- usando o papel dono, que tem BYPASSRLS.

CREATE OR REPLACE FUNCTION endurance_main.current_org() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;

ALTER TABLE endurance_main."Organization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Organization" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Organization";
CREATE POLICY org_isolation ON endurance_main."Organization" USING ("id" = endurance_main.current_org()) WITH CHECK ("id" = endurance_main.current_org());

ALTER TABLE endurance_main."ProfessionalProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ProfessionalProfile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ProfessionalProfile";
CREATE POLICY org_isolation ON endurance_main."ProfessionalProfile" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."DocumentTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."DocumentTemplate" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."DocumentTemplate";
CREATE POLICY org_isolation ON endurance_main."DocumentTemplate" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Certificate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Certificate" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Certificate";
CREATE POLICY org_isolation ON endurance_main."Certificate" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Prescription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Prescription" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Prescription";
CREATE POLICY org_isolation ON endurance_main."Prescription" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PrescriptionItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PrescriptionItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PrescriptionItem";
CREATE POLICY org_isolation ON endurance_main."PrescriptionItem" USING (EXISTS (SELECT 1 FROM endurance_main."Prescription" p WHERE p."id" = "prescriptionId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Prescription" p WHERE p."id" = "prescriptionId"));

ALTER TABLE endurance_main."WaitlistEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."WaitlistEntry" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."WaitlistEntry";
CREATE POLICY org_isolation ON endurance_main."WaitlistEntry" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ScheduleBlock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ScheduleBlock" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ScheduleBlock";
CREATE POLICY org_isolation ON endurance_main."ScheduleBlock" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ReceiptSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ReceiptSettings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ReceiptSettings";
CREATE POLICY org_isolation ON endurance_main."ReceiptSettings" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Location" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Location" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Location";
CREATE POLICY org_isolation ON endurance_main."Location" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ProductStock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ProductStock" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ProductStock";
CREATE POLICY org_isolation ON endurance_main."ProductStock" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ApiKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ApiKey" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ApiKey";
CREATE POLICY org_isolation ON endurance_main."ApiKey" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ThemeSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ThemeSettings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ThemeSettings";
CREATE POLICY org_isolation ON endurance_main."ThemeSettings" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Subscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Subscription" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Subscription";
CREATE POLICY org_isolation ON endurance_main."Subscription" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Invoice" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Invoice";
CREATE POLICY org_isolation ON endurance_main."Invoice" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."AiUsage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."AiUsage" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."AiUsage";
CREATE POLICY org_isolation ON endurance_main."AiUsage" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ImportedInvoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ImportedInvoice" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ImportedInvoice";
CREATE POLICY org_isolation ON endurance_main."ImportedInvoice" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ImportedInvoiceItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ImportedInvoiceItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ImportedInvoiceItem";
CREATE POLICY org_isolation ON endurance_main."ImportedInvoiceItem" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."DfeSync" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."DfeSync" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."DfeSync";
CREATE POLICY org_isolation ON endurance_main."DfeSync" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseSettings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseSettings";
CREATE POLICY org_isolation ON endurance_main."PurchaseSettings" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseApprover" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseApprover" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseApprover";
CREATE POLICY org_isolation ON endurance_main."PurchaseApprover" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseOrderApproval" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseOrderApproval" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseOrderApproval";
CREATE POLICY org_isolation ON endurance_main."PurchaseOrderApproval" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Category" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Category" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Category";
CREATE POLICY org_isolation ON endurance_main."Category" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Supplier" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Supplier" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Supplier";
CREATE POLICY org_isolation ON endurance_main."Supplier" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."SupplierContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."SupplierContact" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."SupplierContact";
CREATE POLICY org_isolation ON endurance_main."SupplierContact" USING (EXISTS (SELECT 1 FROM endurance_main."Supplier" p WHERE p."id" = "supplierId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Supplier" p WHERE p."id" = "supplierId"));

ALTER TABLE endurance_main."ProductSupplier" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ProductSupplier" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ProductSupplier";
CREATE POLICY org_isolation ON endurance_main."ProductSupplier" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."CostCenter" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CostCenter" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CostCenter";
CREATE POLICY org_isolation ON endurance_main."CostCenter" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseOrder" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseOrder" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseOrder";
CREATE POLICY org_isolation ON endurance_main."PurchaseOrder" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseOrderItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseOrderItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseOrderItem";
CREATE POLICY org_isolation ON endurance_main."PurchaseOrderItem" USING (EXISTS (SELECT 1 FROM endurance_main."PurchaseOrder" p WHERE p."id" = "orderId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."PurchaseOrder" p WHERE p."id" = "orderId"));

ALTER TABLE endurance_main."CashSession" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CashSession" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CashSession";
CREATE POLICY org_isolation ON endurance_main."CashSession" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."CashMovement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CashMovement" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CashMovement";
CREATE POLICY org_isolation ON endurance_main."CashMovement" USING (EXISTS (SELECT 1 FROM endurance_main."CashSession" p WHERE p."id" = "sessionId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."CashSession" p WHERE p."id" = "sessionId"));

ALTER TABLE endurance_main."FinancialEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FinancialEntry" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FinancialEntry";
CREATE POLICY org_isolation ON endurance_main."FinancialEntry" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."FiscalConfig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalConfig" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalConfig";
CREATE POLICY org_isolation ON endurance_main."FiscalConfig" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."FiscalDocument" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalDocument" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalDocument";
CREATE POLICY org_isolation ON endurance_main."FiscalDocument" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."FiscalEmission" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalEmission" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalEmission";
CREATE POLICY org_isolation ON endurance_main."FiscalEmission" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."FiscalEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalEvent" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalEvent";
CREATE POLICY org_isolation ON endurance_main."FiscalEvent" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."FiscalDocumentArchive" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalDocumentArchive" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalDocumentArchive";
CREATE POLICY org_isolation ON endurance_main."FiscalDocumentArchive" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Customer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Customer" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Customer";
CREATE POLICY org_isolation ON endurance_main."Customer" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PatientProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PatientProfile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PatientProfile";
CREATE POLICY org_isolation ON endurance_main."PatientProfile" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PatientAttachment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PatientAttachment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PatientAttachment";
CREATE POLICY org_isolation ON endurance_main."PatientAttachment" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."StudentProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."StudentProfile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."StudentProfile";
CREATE POLICY org_isolation ON endurance_main."StudentProfile" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."WorkoutPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."WorkoutPlan" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."WorkoutPlan";
CREATE POLICY org_isolation ON endurance_main."WorkoutPlan" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."WorkoutItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."WorkoutItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."WorkoutItem";
CREATE POLICY org_isolation ON endurance_main."WorkoutItem" USING (EXISTS (SELECT 1 FROM endurance_main."WorkoutPlan" p WHERE p."id" = "planId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."WorkoutPlan" p WHERE p."id" = "planId"));

ALTER TABLE endurance_main."PhysicalAssessment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PhysicalAssessment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PhysicalAssessment";
CREATE POLICY org_isolation ON endurance_main."PhysicalAssessment" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Anamnese" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Anamnese" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Anamnese";
CREATE POLICY org_isolation ON endurance_main."Anamnese" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."AnamneseItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."AnamneseItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."AnamneseItem";
CREATE POLICY org_isolation ON endurance_main."AnamneseItem" USING (EXISTS (SELECT 1 FROM endurance_main."Anamnese" p WHERE p."id" = "anamneseId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Anamnese" p WHERE p."id" = "anamneseId"));

ALTER TABLE endurance_main."MealPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."MealPlan" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."MealPlan";
CREATE POLICY org_isolation ON endurance_main."MealPlan" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."MealPlanItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."MealPlanItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."MealPlanItem";
CREATE POLICY org_isolation ON endurance_main."MealPlanItem" USING (EXISTS (SELECT 1 FROM endurance_main."MealPlan" p WHERE p."id" = "planId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."MealPlan" p WHERE p."id" = "planId"));

ALTER TABLE endurance_main."PatientMetric" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PatientMetric" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PatientMetric";
CREATE POLICY org_isolation ON endurance_main."PatientMetric" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ClinicalNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ClinicalNote" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ClinicalNote";
CREATE POLICY org_isolation ON endurance_main."ClinicalNote" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Appointment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Appointment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Appointment";
CREATE POLICY org_isolation ON endurance_main."Appointment" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Product" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Product" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Product";
CREATE POLICY org_isolation ON endurance_main."Product" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Sale" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Sale" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Sale";
CREATE POLICY org_isolation ON endurance_main."Sale" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."SaleItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."SaleItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."SaleItem";
CREATE POLICY org_isolation ON endurance_main."SaleItem" USING (EXISTS (SELECT 1 FROM endurance_main."Sale" p WHERE p."id" = "saleId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Sale" p WHERE p."id" = "saleId"));

ALTER TABLE endurance_main."SalePayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."SalePayment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."SalePayment";
CREATE POLICY org_isolation ON endurance_main."SalePayment" USING (EXISTS (SELECT 1 FROM endurance_main."Sale" p WHERE p."id" = "saleId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Sale" p WHERE p."id" = "saleId"));

ALTER TABLE endurance_main."User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."User" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."User";
CREATE POLICY org_isolation ON endurance_main."User" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Invite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Invite" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Invite";
CREATE POLICY org_isolation ON endurance_main."Invite" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

-- PlatformAuditLog: trilha de auditoria do catálogo comercial (T2). Sem política de propósito.
ALTER TABLE endurance_main."PlatformAuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PlatformAuditLog" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PlatformAuditLog";

ALTER TABLE endurance_main."ActivityLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ActivityLog" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ActivityLog";
CREATE POLICY org_isolation ON endurance_main."ActivityLog" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."OrgModule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."OrgModule" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."OrgModule";
CREATE POLICY org_isolation ON endurance_main."OrgModule" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PixCharge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PixCharge" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PixCharge";
CREATE POLICY org_isolation ON endurance_main."PixCharge" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PixConfig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PixConfig" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PixConfig";
CREATE POLICY org_isolation ON endurance_main."PixConfig" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."WhatsAppConfig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."WhatsAppConfig" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."WhatsAppConfig";
CREATE POLICY org_isolation ON endurance_main."WhatsAppConfig" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."WhatsAppMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."WhatsAppMessage" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."WhatsAppMessage";
CREATE POLICY org_isolation ON endurance_main."WhatsAppMessage" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseRequisition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseRequisition" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseRequisition";
CREATE POLICY org_isolation ON endurance_main."PurchaseRequisition" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."PurchaseRequisitionItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseRequisitionItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseRequisitionItem";
CREATE POLICY org_isolation ON endurance_main."PurchaseRequisitionItem" USING (EXISTS (SELECT 1 FROM endurance_main."PurchaseRequisition" p WHERE p."id" = "requisitionId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."PurchaseRequisition" p WHERE p."id" = "requisitionId"));

ALTER TABLE endurance_main."PurchaseApproval" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PurchaseApproval" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PurchaseApproval";
CREATE POLICY org_isolation ON endurance_main."PurchaseApproval" USING (EXISTS (SELECT 1 FROM endurance_main."PurchaseRequisition" p WHERE p."id" = "requisitionId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."PurchaseRequisition" p WHERE p."id" = "requisitionId"));

ALTER TABLE endurance_main."Quotation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Quotation" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Quotation";
CREATE POLICY org_isolation ON endurance_main."Quotation" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."QuotationItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."QuotationItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."QuotationItem";
CREATE POLICY org_isolation ON endurance_main."QuotationItem" USING (EXISTS (SELECT 1 FROM endurance_main."Quotation" p WHERE p."id" = "quotationId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Quotation" p WHERE p."id" = "quotationId"));

ALTER TABLE endurance_main."QuotationSupplier" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."QuotationSupplier" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."QuotationSupplier";
CREATE POLICY org_isolation ON endurance_main."QuotationSupplier" USING (EXISTS (SELECT 1 FROM endurance_main."Quotation" p WHERE p."id" = "quotationId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Quotation" p WHERE p."id" = "quotationId"));

ALTER TABLE endurance_main."QuotationSupplierItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."QuotationSupplierItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."QuotationSupplierItem";
CREATE POLICY org_isolation ON endurance_main."QuotationSupplierItem" USING (EXISTS (SELECT 1 FROM endurance_main."QuotationSupplier" p WHERE p."id" = "quotationSupplierId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."QuotationSupplier" p WHERE p."id" = "quotationSupplierId"));

ALTER TABLE endurance_main."Receipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Receipt" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Receipt";
CREATE POLICY org_isolation ON endurance_main."Receipt" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ReceiptItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ReceiptItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ReceiptItem";
CREATE POLICY org_isolation ON endurance_main."ReceiptItem" USING (EXISTS (SELECT 1 FROM endurance_main."Receipt" p WHERE p."id" = "receiptId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Receipt" p WHERE p."id" = "receiptId"));

ALTER TABLE endurance_main."StockMovement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."StockMovement" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."StockMovement";
CREATE POLICY org_isolation ON endurance_main."StockMovement" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."BrandKit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."BrandKit" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."BrandKit";
CREATE POLICY org_isolation ON endurance_main."BrandKit" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."Campaign" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Campaign" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Campaign";
CREATE POLICY org_isolation ON endurance_main."Campaign" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."CampaignSlide" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CampaignSlide" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CampaignSlide";
CREATE POLICY org_isolation ON endurance_main."CampaignSlide" USING (EXISTS (SELECT 1 FROM endurance_main."Campaign" p WHERE p."id" = "campaignId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Campaign" p WHERE p."id" = "campaignId"));

ALTER TABLE endurance_main."MarketingSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."MarketingSubscription" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."MarketingSubscription";
CREATE POLICY org_isolation ON endurance_main."MarketingSubscription" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."CreditLedger" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CreditLedger" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CreditLedger";
CREATE POLICY org_isolation ON endurance_main."CreditLedger" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."StockCount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."StockCount" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."StockCount";
CREATE POLICY org_isolation ON endurance_main."StockCount" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."StockCountItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."StockCountItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."StockCountItem";
CREATE POLICY org_isolation ON endurance_main."StockCountItem" USING (EXISTS (SELECT 1 FROM endurance_main."StockCount" p WHERE p."id" = "stockCountId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."StockCount" p WHERE p."id" = "stockCountId"));

ALTER TABLE endurance_main."ClinicalAnalysisCache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ClinicalAnalysisCache" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ClinicalAnalysisCache";
CREATE POLICY org_isolation ON endurance_main."ClinicalAnalysisCache" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."LabExam" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."LabExam" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."LabExam";
CREATE POLICY org_isolation ON endurance_main."LabExam" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."DocumentSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."DocumentSettings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."DocumentSettings";
CREATE POLICY org_isolation ON endurance_main."DocumentSettings" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."CompanyContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."CompanyContact" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."CompanyContact";
CREATE POLICY org_isolation ON endurance_main."CompanyContact" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

-- Plan: catálogo publicado em /precos. Leitura livre, escrita só do dono.
ALTER TABLE endurance_main."Plan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Plan" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Plan";
DROP POLICY IF EXISTS catalogo_leitura ON endurance_main."Plan";
CREATE POLICY catalogo_leitura ON endurance_main."Plan" FOR SELECT USING (true);

-- PlanVersion: preço publicado em /precos. Leitura livre, escrita só do dono.
ALTER TABLE endurance_main."PlanVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."PlanVersion" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."PlanVersion";
DROP POLICY IF EXISTS catalogo_leitura ON endurance_main."PlanVersion";
CREATE POLICY catalogo_leitura ON endurance_main."PlanVersion" FOR SELECT USING (true);

ALTER TABLE endurance_main."InvoiceLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."InvoiceLine" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."InvoiceLine";
CREATE POLICY org_isolation ON endurance_main."InvoiceLine" USING (EXISTS (SELECT 1 FROM endurance_main."Invoice" p WHERE p."id" = "invoiceId")) WITH CHECK (EXISTS (SELECT 1 FROM endurance_main."Invoice" p WHERE p."id" = "invoiceId"));

-- FiscalSupplierContract: custo por documento do fornecedor — é o piso da nossa margem, e um cliente que o lê sabe exatamente quanto sobra em cada nota dele. Sem política de propósito.
ALTER TABLE endurance_main."FiscalSupplierContract" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."FiscalSupplierContract" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalSupplierContract";

ALTER TABLE endurance_main."Attachment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."Attachment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."Attachment";
CREATE POLICY org_isolation ON endurance_main."Attachment" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

ALTER TABLE endurance_main."ProductLot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE endurance_main."ProductLot" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON endurance_main."ProductLot";
CREATE POLICY org_isolation ON endurance_main."ProductLot" USING ("organizationId" = endurance_main.current_org()) WITH CHECK ("organizationId" = endurance_main.current_org());

-- Privilégios do papel restrito. Sem DDL, sem ownership: só o CRUD.
GRANT USAGE ON SCHEMA endurance_main TO endurance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA endurance_main TO endurance_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA endurance_main TO endurance_app;
GRANT EXECUTE ON FUNCTION endurance_main.current_org() TO endurance_app;

-- Tabela criada por migração futura já nasce acessível ao papel do app
-- (mas NÃO nasce com política: o verificador acusa a falta).
ALTER DEFAULT PRIVILEGES IN SCHEMA endurance_main
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO endurance_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA endurance_main
  GRANT USAGE, SELECT ON SEQUENCES TO endurance_app;
