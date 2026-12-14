CREATE OR REPLACE FUNCTION public.user_can_edit_assessment(assessment_id_param uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.ai_assessments a
    LEFT JOIN public.user_roles ur ON ur.user_id = auth.uid()
    WHERE a.id = assessment_id_param
      AND (
        a.created_by = auth.uid()
        OR ur.role IN ('admin', 'owner')
      )
  );
$function$;