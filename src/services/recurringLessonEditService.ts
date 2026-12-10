import { supabase } from '@/integrations/supabase/client';
import { format, addDays, addWeeks, differenceInMinutes, getDay, setDay, parseISO } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';
import { ukInstant, ukDateOf, ukTimeOf, addUkDays, ukDayShift, UK_TZ } from '@/utils/ukWallClock';
import { createUKDateTime, convertUKToUTC, convertUTCToUK } from '@/utils/timezone';

export interface LessonUpdate {
  title?: string;
  description?: string;
  subject?: string;
  tutor_id?: string;
  start_time?: string;
  end_time?: string;
  is_group?: boolean;
  selectedStudents?: number[];
  student_ids?: number[];
}

export enum EditScope {
  THIS_LESSON_ONLY = 'this_lesson_only',
  ALL_FUTURE_LESSONS = 'all_future_lessons'
}

export interface EditRecurringOptions {
  editScope: EditScope;
  affectedLessonsCount?: number;
  isRecurringLesson: boolean;
  isRecurringInstance: boolean;
  parentLessonId?: string;
  instanceDate?: string;
}

const regenerateAllParticipantUrls = async (lessonId: string) => {
  try {
    console.log('Regenerating all participant URLs for lesson:', lessonId);
    
    // Delete all existing participant URLs for this lesson
    const { error: deleteError } = await supabase
      .from('lesson_participant_urls')
      .delete()
      .eq('lesson_id', lessonId);
    
    if (deleteError) {
      console.error('Error deleting old participant URLs:', deleteError);
    } else {
      console.log('✅ Deleted old participant URLs');
    }
    
    // Create new room with new tutor and regenerate all URLs
    const { data, error } = await supabase.functions.invoke('lesson-space-integration', {
      body: {
        action: 'create-room',
        lessonId: lessonId
      }
    });

    if (error) {
      console.error('Error regenerating participant URLs:', error);
      return null;
    }

    if (data && data.success) {
      console.log('✅ All participant URLs regenerated successfully:', data);
      return data;
    }
    
    return null;
  } catch (error) {
    console.error('Error in regenerateAllParticipantUrls:', error);
    return null;
  }
};

// Update only a single recurring instance
export const updateSingleRecurringInstance = async (
  lessonId: string, 
  updates: LessonUpdate
): Promise<void> => {
  console.log('Updating single recurring instance:', lessonId);
  
  const { selectedStudents, ...lessonData } = updates;
  
  // Check if tutor is changing
  const tutorChanged = updates.tutor_id !== undefined;
  
  // Check if students are changing
  const studentsChanged = selectedStudents !== undefined;
  
  // Update the lesson
  const { error: lessonError } = await supabase
    .from('lessons')
    .update(lessonData)
    .eq('id', lessonId);
  
  if (lessonError) throw lessonError;
  
  // Update students if provided
  if (studentsChanged && selectedStudents) {
    // Get existing students BEFORE making changes for diff
    const { data: existingStudentData } = await supabase
      .from('lesson_students')
      .select('student_id')
      .eq('lesson_id', lessonId);
    
    const oldStudentIds = existingStudentData?.map(s => s.student_id) || [];

    // Delete existing lesson_students entries
    const { error: deleteError } = await supabase
      .from('lesson_students')
      .delete()
      .eq('lesson_id', lessonId);
    
    if (deleteError) throw deleteError;
    
    // Add updated students
    if (selectedStudents.length > 0) {
      const lessonStudentsData = selectedStudents.map(studentId => ({
        lesson_id: lessonId,
        student_id: studentId
      }));
      
      const { error: studentsError } = await supabase
        .from('lesson_students')
        .insert(lessonStudentsData);
      
      if (studentsError) throw studentsError;
    }

    // Send enrollment notifications for added/removed students
    const addedStudents = selectedStudents.filter(id => !oldStudentIds.includes(id));
    const removedStudents = oldStudentIds.filter(id => !selectedStudents.includes(id));

    if (addedStudents.length > 0) {
      supabase.functions.invoke('send-enrollment-notification', {
        body: { studentIds: addedStudents, action: 'added' }
      }).catch(err => console.error('Failed to send added enrollment notification:', err));
    }
    if (removedStudents.length > 0) {
      supabase.functions.invoke('send-enrollment-notification', {
        body: { studentIds: removedStudents, action: 'removed' }
      }).catch(err => console.error('Failed to send removed enrollment notification:', err));
    }
  }
  
  // Regenerate participant URLs if tutor or students changed
  if (tutorChanged || studentsChanged) {
    console.log('Tutor or students changed, regenerating participant URLs');
    const roomData = await regenerateAllParticipantUrls(lessonId);
    if (!roomData) {
      console.warn('Failed to regenerate URLs for lesson after tutor/student change');
    }
  }
  
  console.log('Successfully updated single recurring instance');
};

// Create update data (non-time fields only, time will be calculated per instance)
const createUpdateData = (updates: LessonUpdate) => {
  const updateData: any = {};
  
  if (updates.title) updateData.title = updates.title;
  if (updates.description !== undefined) updateData.description = updates.description;
  if (updates.subject) updateData.subject = updates.subject;
  if (updates.tutor_id) updateData.tutor_id = updates.tutor_id;
  if (updates.is_group !== undefined) updateData.is_group = updates.is_group;
  
  return updateData;
};

// Apply time updates to a specific lesson instance using duration-based approach.
// If dayDelta is non-zero, the instance's date is shifted by that many days
// (e.g. Mon -> Wed = +2) before applying the new time-of-day. This lets users
// change the day-of-week of a recurring lesson series.
const applyTimeUpdatesToInstance = (
  instanceLesson: any,
  newStartTime: Date,
  newEndTime: Date,
  dayDelta: number = 0
) => {
  // Get the instance date (preserve the specific date of this instance), then shift by dayDelta
  // Work in UK calendar dates and UK wall-clock times so clock changes and the
  // browser's own timezone never shift the lesson.
  const ukDate = addUkDays(ukDateOf(new Date(instanceLesson.start_time)), dayDelta);
  const instanceStartTime = ukInstant(ukDate, ukTimeOf(newStartTime));
  const durationMs = newEndTime.getTime() - newStartTime.getTime();
  const instanceEndTime = new Date(instanceStartTime.getTime() + durationMs);

  return {
    start_time: instanceStartTime.toISOString(),
    end_time: instanceEndTime.toISOString()
  };
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const updateAllFutureLessons = async (
  lessonId: string, 
  updates: LessonUpdate, 
  fromDate?: string
): Promise<number> => {
  console.log('Starting updateAllFutureLessons with updates:', updates);
  
  try {
    // Get the original lesson details
    const { data: originalLesson, error: fetchError } = await supabase
      .from('lessons')
      .select('*')
      .eq('id', lessonId)
      .single();

    if (fetchError || !originalLesson) {
      throw new Error('Failed to fetch original lesson details');
    }

    // Determine the date to start updates from - use actual datetime to ensure current lesson is included
    const startDate = fromDate ? parseISO(fromDate) : new Date();
    
    // Create base update data (non-time fields)
    const baseUpdateData = createUpdateData(updates);
    const hasTimeChanges = updates.start_time || updates.end_time;
    const tutorChanged = updates.tutor_id && updates.tutor_id !== originalLesson.tutor_id;

    // Compute day-of-week delta (in UK timezone) so we can shift instances when
    // the user changes the day (e.g. Mon -> Wed). Compare the original lesson's
    // start time to the new start time the user submitted.
    let dayDelta = 0;
    let newRecurrenceDay: string | null = null;
    if (hasTimeChanges && updates.start_time) {
      const newStart = new Date(updates.start_time);
      // Real UK calendar-day difference, so Fri -> Sun moves forward 2 days
      // instead of back 5 onto a lesson that already exists.
      dayDelta = ukDayShift(new Date(originalLesson.start_time), newStart);
      if (dayDelta !== 0) {
        newRecurrenceDay = formatInTimeZone(newStart, UK_TZ, 'EEEE');
        console.log(`Day change detected: shifting series by ${dayDelta} days to ${newRecurrenceDay}`);
      }
    }

    // Find all future lessons to update - use gt with 1 second earlier to ensure current lesson is included
    const inclusiveStartDate = new Date(startDate.getTime() - 1000); // 1 second earlier
    
    // Determine if we're editing the original lesson or an instance
    const isEditingOriginal = originalLesson.parent_lesson_id === null;
    
    let futureLessonsQuery = supabase
      .from('lessons')
      .select('*')
      .gte('start_time', inclusiveStartDate.toISOString())
      .order('start_time', { ascending: true });
    
    if (isEditingOriginal) {
      // For original lesson: find the lesson itself AND all its instances
      futureLessonsQuery = futureLessonsQuery.or(`id.eq.${lessonId},parent_lesson_id.eq.${lessonId}`);
    } else {
      // For instances: find all instances with the same parent
      futureLessonsQuery = futureLessonsQuery.eq('parent_lesson_id', originalLesson.parent_lesson_id);
    }
    
    const { data: futureLessons, error: queryError } = await futureLessonsQuery;

    if (queryError) {
      throw new Error(`Failed to fetch future lessons: ${queryError.message}`);
    }

    if (!futureLessons || futureLessons.length === 0) {
      console.log('No future lessons found to update');
      return 0;
    }

    console.log(`Found ${futureLessons.length} future lessons to update`);

    let updatedCount = 0;
    const batchSize = 10;
    
    // Process lessons in batches
    for (let i = 0; i < futureLessons.length; i += batchSize) {
      const batch = futureLessons.slice(i, i + batchSize);
      
      // Process each lesson in the batch
      for (const lesson of batch) {
        let updateData: any = { ...baseUpdateData };
        
        // Apply time changes if needed (using duration-based approach like working code)
        if (hasTimeChanges) {
          const timeUpdates = applyTimeUpdatesToInstance(
            lesson,
            new Date(updates.start_time!),
            new Date(updates.end_time!),
            dayDelta
          );
          updateData = { ...updateData, ...timeUpdates };
        }

        // If this is the parent recurring lesson and the day-of-week changed,
        // also persist the new recurrence_day so future auto-generated instances
        // use the correct weekday.
        if (newRecurrenceDay && lesson.id === lessonId && (lesson as any).is_recurring) {
          updateData.recurrence_day = newRecurrenceDay;
        }

        // Update the lesson
        const { error: updateError } = await supabase
          .from('lessons')
          .update(updateData)
          .eq('id', lesson.id);

        if (updateError) {
          console.error(`Failed to update lesson ${lesson.id}:`, updateError);
          throw new Error(`Failed to update lesson: ${updateError.message}`);
        }

        updatedCount++;
      }
    }

    // Keep the series record in step with the change, so later weeks are
    // generated on the new day, time and tutor.
    const groupUpdate: any = {};
    if (hasTimeChanges && updates.start_time && updates.end_time) {
      const s = new Date(updates.start_time);
      groupUpdate.schedule_weekday = Number(formatInTimeZone(s, UK_TZ, 'i'));
      groupUpdate.schedule_start_time = formatInTimeZone(s, UK_TZ, 'HH:mm:ss');
      groupUpdate.schedule_end_time = formatInTimeZone(new Date(updates.end_time), UK_TZ, 'HH:mm:ss');
    }
    if (updates.tutor_id) groupUpdate.current_tutor_id = updates.tutor_id;
    if (Object.keys(groupUpdate).length > 0) {
      const { error: groupError } = await supabase
        .from('recurring_lesson_groups')
        .update(groupUpdate)
        .eq('original_lesson_id', originalLesson.parent_lesson_id || lessonId);
      if (groupError) console.error('Failed to sync series schedule:', groupError);
    }

    // Update student associations and generate URLs if students changed
    if (updates.student_ids || updates.selectedStudents) {
      const studentIds = updates.student_ids || updates.selectedStudents || [];
      console.log('Updating student associations for future lessons');
      
      // Get existing students before making changes to identify new ones
      const { data: existingStudents } = await supabase
        .from('lesson_students')
        .select('student_id')
        .eq('lesson_id', lessonId);
      
      const existingStudentIds = existingStudents?.map(s => s.student_id) || [];
      const newStudentIds = studentIds.filter(id => !existingStudentIds.includes(id));
      const removedStudentIds = existingStudentIds.filter(id => !studentIds.includes(id));
      
      // Remove existing student associations for future lessons
      const { error: deleteError } = await supabase
        .from('lesson_students')
        .delete()
        .in('lesson_id', futureLessons.map(l => l.id));

      if (deleteError) {
        console.error('Failed to delete existing student associations:', deleteError);
      }

      // Add new student associations
      if (studentIds.length > 0) {
        const newAssociations = [];
        for (const lesson of futureLessons) {
          for (const studentId of studentIds) {
            newAssociations.push({
              lesson_id: lesson.id,
              student_id: studentId
            });
          }
        }

        const { error: insertError } = await supabase
          .from('lesson_students')
          .insert(newAssociations);

        if (insertError) {
          console.error('Failed to create new student associations:', insertError);
          throw new Error(`Failed to update student associations: ${insertError.message}`);
        }
      }

      // Send enrollment notifications (once per student, not per lesson instance)
      if (newStudentIds.length > 0) {
        supabase.functions.invoke('send-enrollment-notification', {
          body: { studentIds: newStudentIds, action: 'added' }
        }).catch(err => console.error('Failed to send added enrollment notification:', err));
      }
      if (removedStudentIds.length > 0) {
        supabase.functions.invoke('send-enrollment-notification', {
          body: { studentIds: removedStudentIds, action: 'removed' }
        }).catch(err => console.error('Failed to send removed enrollment notification:', err));
      }
      
      // Generate participant URLs for newly added students
      if (newStudentIds.length > 0) {
        console.log(`Generating participant URLs for ${newStudentIds.length} new students in ${futureLessons.length} future lessons`);
        
        // Generate URLs for each affected lesson
        for (const lesson of futureLessons) {
          try {
            // Check if lesson has a room - if not, create one first
            if (!lesson.lesson_space_space_id || !lesson.lesson_space_room_id) {
              console.log(`Lesson ${lesson.id} has no room, creating one first`);
              const { error: createError } = await supabase.functions.invoke('lesson-space-integration', {
                body: {
                  action: 'create-room',
                  lessonId: lesson.id
                }
              });
              
              if (createError) {
                console.error(`Failed to create room for lesson ${lesson.id}:`, createError);
                continue; // Skip to next lesson
              }
            } else {
              // Room exists, add new students to it
              const { error: urlError } = await supabase.functions.invoke('lesson-space-integration', {
                body: {
                  action: 'add-students-to-room',
                  lessonId: lesson.id,
                  newStudentIds: newStudentIds
                }
              });
              
              if (urlError) {
                console.error(`Failed to generate URLs for lesson ${lesson.id}:`, urlError);
              } else {
                console.log(`Generated URLs for ${newStudentIds.length} new students in lesson ${lesson.id}`);
              }
            }
          } catch (urlError) {
            console.error(`Error generating URLs for lesson ${lesson.id}:`, urlError);
          }
        }
      }
    }

    // Regenerate ALL participant URLs if tutor changed
    if (tutorChanged) {
      console.log('Tutor changed, regenerating all participant URLs for future lessons');
      
      for (const lesson of futureLessons) {
        try {
          await regenerateAllParticipantUrls(lesson.id);
          console.log(`✅ Regenerated all URLs for lesson ${lesson.id}`);
        } catch (roomError) {
          console.error(`Failed to regenerate URLs for lesson ${lesson.id}:`, roomError);
        }
      }
    }

    console.log(`Successfully updated ${updatedCount} future lessons`);
    return updatedCount;

  } catch (error) {
    console.error('Error in updateAllFutureLessons:', error);
    throw error;
  }
};

// Get count of affected lessons for preview
export const getAffectedLessonsCount = async (
  lessonId: string,
  editScope: EditScope
): Promise<number> => {
  if (editScope === EditScope.THIS_LESSON_ONLY) {
    return 1;
  }
  
  // Get the lesson to determine structure
  const { data: currentLesson } = await supabase
    .from('lessons')
    .select('parent_lesson_id, is_recurring, is_recurring_instance, instance_date, start_time')
    .eq('id', lessonId)
    .single();
  
  if (!currentLesson) return 0;
  
  let parentLessonId: string;
  let fromDate: string;
  
  if (currentLesson.is_recurring_instance && currentLesson.parent_lesson_id) {
    parentLessonId = currentLesson.parent_lesson_id;
    fromDate = currentLesson.instance_date || format(new Date(currentLesson.start_time), 'yyyy-MM-dd');
  } else {
    parentLessonId = lessonId;
    fromDate = format(new Date(), 'yyyy-MM-dd');
  }
  
  // Count future instances
  const { count, error } = await supabase
    .from('lessons')
    .select('*', { count: 'exact', head: true })
    .eq('parent_lesson_id', parentLessonId)
    .eq('is_recurring_instance', true)
    .gte('instance_date', fromDate);
  
  if (error) {
    console.error('Error counting affected lessons:', error);
    return 0;
  }
  
  // Only count parent lesson if we're editing the parent lesson itself
  // When editing a child instance, don't count the parent lesson
  const parentLessonCount = currentLesson.is_recurring_instance ? 0 : 1;
  return (count || 0) + parentLessonCount;
};